/* 云计算资源四页签（服务器 / 云主机 / 代理 / 边缘计算）。前三页数据走 /api/machines。
   状态、最近心跳是运行态字段（由 Agent 经 MCP 上报），表单里不出现；
   绑定是普通文本字段，随添加/编辑一起保存。
   二期接入：服务器改为极简录入（IP、用户名、密码或密钥二选一、备注），
   保存后用存好的配置真连 SSH 探活回填主机名、系统、内核与架构；卡片只
   展示备注、主机名、系统与主机 IP，用户名只在编辑弹窗里出现，密码经
   「查看 SSH 密码」走 reveal 接口；打开列表时对过期条目后台补测（暂无
   Cron，阈值 10 分钟）。
   云主机走服务商连接向导（华为云 API / MCP 通用）导入设备，凭据加密存、
   设备可改本地别名、可从连接手动同步；Workers 存 Cloudflare 账号 ID 与
   API 令牌（加密保存），可实时查看该账号名下的 Workers。
   分组：三页签共用一个分组池（groups 表 scope=machines），按分组分区
   展示、未分组置后；分组可改名/删除，删组后条目回未分组、不删条目。
   代理页签：只展示 MiSub API 返回的数据（/api/misub 读 D1 快照）；同步靠
   hourly cron 按连接间隔和手动「同步」（5 分钟冷却）；凭据明文显示，点文字复制。 */
(function () {
  var C = window.HiveCommon;
  var ownerPage = document.getElementById("page");
  var mountPage = C.mount.bind(null, ownerPage);
  var TAB_PATHS = { servers: "/machines", hosts: "/machines/hosts", edge: "/machines/edge", proxy: "/machines/proxy" };
  function tabFromUrl() {
    var seg = location.pathname.replace(/^\/machines\/?/, "");
    if (seg === "hosts" || seg === "edge" || seg === "proxy") return seg;
    var hash = location.hash === "#workers" ? "#edge" : location.hash;
    if (hash === "#hosts" || hash === "#edge" || hash === "#proxy") return hash.slice(1);
    return "servers";
  }
  var activeTab = tabFromUrl();
  if (location.hash) history.replaceState(null, "", TAB_PATHS[activeTab]);
  var API_KIND = { server: "server", host: "cloud", worker: "worker" };
  var TITLE_FOR = { server: "服务器", host: "云主机", worker: "服务商" };

  var state = {
    items: [], connections: [], groups: [], loaded: false, loadError: "",
    misubMeta: null, misubMetaLoaded: false,
    misub: null, misubSnapshotLoaded: false, misubSnapshotLoading: false,
    misubError: "",
  };
  // Full credential values stay off the list payloads. Each surface fetches
  // its own row and caches it for the rest of the page session.
  var connCreds = {};
  var workerTokens = {};



  function byKind(uiKind) {
    var kind = API_KIND[uiKind];
    return state.items.filter(function (item) { return item.kind === kind; });
  }

  
  // ---- 管理弹窗（点卡片信息区打开） ----

  function openManage(key) {
    if (!key) return;
    var parts = key.split(":");
    if (parts[0] !== "machine") return;
    var kind = parts[1];
    var id = parts.slice(2).join(":");
    var found = null;
    state.items.forEach(function (entry) {
      if (entry.id === id) found = entry;
    });
    if (found) openMachineManage(kind, found);
  }

  var REMOTE_STATE_LABELS = {
    creating: "创建中", starting: "启动中", running: "运行中", stopping: "停止中",
    stopped: "已停止", suspending: "暂停中", suspended: "已暂停", resuming: "恢复中",
    deleting: "删除中", deleted: "已删除", error: "运行异常",
  };
  function remoteStateOf(item) {
    if (item.remote_state) return item.remote_state;
    return item.status === "running" ? "running" : "stopped";
  }
  function remoteStateLabel(item) {
    return REMOTE_STATE_LABELS[remoteStateOf(item)] || (item.status === "running" ? "运行中" : "已停止");
  }
  function powerFor(item) {
    var st = remoteStateOf(item);
    if (st === "stopped" || st === "error") return { label: "唤醒", action: "start" };
    if (st === "suspended") return { label: "唤醒", action: "resume" };
    if (st === "running") return { label: "暂停", action: "suspend" };
    return { label: remoteStateLabel(item), action: "" };
  }
  function displayName(item) {
    return item && item.note ? item.note : item ? item.name : "";
  }
  // Card title rule for devices: the note wins, then the fetched
  // hostname, then the stored name, then the IP.
  function deviceTitle(item) {
    return item.note || item.hostname || item.name || item.ip || "未命名设备";
  }
  function findMachine(id) {
    var found = null;
    state.items.forEach(function (entry) { if (entry.id === id) found = entry; });
    return found;
  }

  function connName(item) {
    if (!item || !item.connection_id) return "";
    var found = null;
    state.connections.forEach(function (conn) { if (conn.id === item.connection_id) found = conn; });
    return found ? found.name : "";
  }

  function providerLabel(provider) {
    if (provider === "instabox") return "InstaBox";
    if (provider === "huawei") return "华为云";
    if (provider === "mcp") return "MCP 通用";
    return provider || "";
  }

  function openMachineManage(kind, item) {
    if (kind === "worker") { openWorkerPanel(item, "account"); return; }
    var id = C.escapeHtml(item.id);
    function row(label, valueHtml) {
      return "<div><dt>" + label + "</dt><dd>" + valueHtml + "</dd></div>";
    }
    var facts = "";
    if (kind === "server") {
      facts =
        row("备注", C.escapeHtml(item.note || "无")) +
        row("主机名", C.escapeHtml(item.hostname || "未填写")) +
        row("系统", C.escapeHtml(item.os || "未填写")) +
        row(
          "主机 IP",
          item.ip
            ? "<span class=\"copy-text\" tabindex=\"0\" role=\"button\" data-copy=\"" + C.escapeHtml(item.ip) + "\" data-label=\"" + C.escapeHtml(item.ip) + "\" title=\"点击复制\">" + C.escapeHtml(item.ip) + "</span>"
            : "未填写"
        );
    } else if (kind === "worker") {
      facts =
        row("平台", item.platform === "vercel" ? "Vercel" : "Cloudflare") +
        (item.platform === "vercel"
          ? row("Team ID", C.escapeHtml(item.team_id || "个人账号"))
          : row("Cloudflare 账号", C.escapeHtml(item.cf_account_id || "未填写"))) +
        row("API 令牌", item.has_api_token ? workerTokenHtml(item, true) : "未填写") +
        row("版本", C.escapeHtml(item.version || "未记录")) +
        row("更新时间", C.escapeHtml(C.formatMinute(item.updated_at) || "—"));
    } else if (item.connection_id) {
      facts =
        row("来源", C.escapeHtml(connName(item) || "服务商连接")) +
        (item.remote_name ? row("主机名称", C.escapeHtml(item.remote_name)) : "") +
        (item.note ? row("备注", C.escapeHtml(item.note)) : "") +
        row("最近同步", C.escapeHtml(item.last_sync_at ? C.formatMinute(item.last_sync_at) || "—" : "尚未同步"));
    } else {
      facts =
        row("厂商", C.escapeHtml(item.vendor || "未填写")) +
        row("接入备注", C.escapeHtml(item.access_note || "无")) +
        row("地域", C.escapeHtml(item.region || "未填写"));
    }
    // 按钮排序：本机操作 → 来源连接 → 日常管理 → 删除类垫底
    var btns = "";
    if (kind === "server") {
      btns += "<button type=\"button\" class=\"secondary\" data-mact=\"probe\" data-kind=\"server\" data-id=\"" + id + "\">同步</button>";
      btns += "<button type=\"button\" class=\"secondary\" data-mact=\"reveal\" data-kind=\"server\" data-id=\"" + id + "\">查看 SSH 密码</button>";
    }
    if (kind === "worker") {
      btns += "<button type=\"button\" class=\"secondary\" data-mact=\"workers\" data-kind=\"worker\" data-id=\"" + id + "\">" + (item.platform === "vercel" ? "查看项目" : "查看 Workers") + "</button>";
    }
    if (item.connection_id) {
      btns += "<button type=\"button\" class=\"secondary\" data-mact=\"snapshots\" data-kind=\"" + kind + "\" data-id=\"" + id + "\">快照</button>";
    }
    btns += "<button type=\"button\" class=\"secondary\" data-mact=\"group\" data-kind=\"" + kind + "\" data-id=\"" + id + "\">设置分组</button>";
    btns += "<button type=\"button\" class=\"secondary\" data-mact=\"edit\" data-kind=\"" + kind + "\" data-id=\"" + id + "\">编辑</button>";
    btns += "<button type=\"button\" class=\"danger\" data-confirm-delete data-delete-label=\"删除" + (kind === "server" ? "服务器" : kind === "worker" ? "边缘计算" : "云主机") + "\" data-mact=\"delete\" data-kind=\"" + kind + "\" data-id=\"" + id + "\">删除</button>";
    var kindLabel = kind === "server" ? "服务器" : kind === "worker" ? "边缘计算" : "云主机";
    var ctrl = C.openManageDialog({
      hideHead: true,
      title: kind === "worker" ? item.name : deviceTitle(item),
      bodyHtml:
        C.manageInfoHead({
          iconHtml: kind === "server"
            ? serverIconBtnHtml(item)
            : HMIcons.svg(kind === "worker" ? (item.platform === "vercel" ? "icon-vercel" : "icon-cloudflare") : "icon-monitor", "icon record-icon"),
          title: kind === "worker" ? item.name : deviceTitle(item),
          sub:
            kindLabel +
            (kind === "server" && item.status ? " " + C.statusPill(item.status) : "") +
            (item.region && kind !== "worker" ? " · " + item.region : ""),
        }) +
        "<div class=\"manage-info-card\"><dl class=\"kv\">" +
        facts +
        "</dl></div>" +
        (kind === "server" ? C.record({ id: item.id, title: "服务器信息", facts: probeFactsRows(item) }) : "") +
        "<div class=\"manage-actions\">" +
        btns +
        "</div>",
    });
    ctrl.dialog.addEventListener("click", handleClick);
  }

  function deleteMachine(kind, item, anchor) {
    var dlg = anchor && anchor.closest ? anchor.closest("[data-manage-dialog]") : null;
    var mount = (dlg && dlg.querySelector("[data-manage-confirm]")) || anchor;
    
      C.api("DELETE", "/api/machines/" + encodeURIComponent(item.id)).then(function (res) {
        if (res.data && res.data.ok) { C.closeCurrentOverlay(); load(); }
      });
    
  }

  var OS_ICONS = [
    ["debian", "Debian"],
    ["ubuntu", "Ubuntu"],
    ["centos", "CentOS"],
    ["fedora", "Fedora"],
    ["arch", "Arch Linux"],
    ["alpine", "Alpine"],
    ["suse", "SUSE"],
    ["redhat", "Red Hat"],
    ["freebsd", "FreeBSD"],
    ["windows", "Windows"],
    ["macos", "macOS"],
    ["linux", "Linux"],
  ];

  function osIconIdForOs(os) {
    var s = String(os || "").toLowerCase();
    if (!s.trim()) return null;
    if (s.indexOf("debian") >= 0) return "debian";
    if (s.indexOf("ubuntu") >= 0) return "ubuntu";
    if (s.indexOf("centos") >= 0) return "centos";
    if (s.indexOf("fedora") >= 0) return "fedora";
    if (s.indexOf("arch") >= 0) return "arch";
    if (s.indexOf("alpine") >= 0) return "alpine";
    if (s.indexOf("suse") >= 0) return "suse";
    if (s.indexOf("red hat") >= 0 || s.indexOf("redhat") >= 0 || s.indexOf("rhel") >= 0) return "redhat";
    if (s.indexOf("freebsd") >= 0) return "freebsd";
    if (s.indexOf("windows") >= 0) return "windows";
    if (s.indexOf("darwin") >= 0 || s.indexOf("mac") >= 0) return "macos";
    return "linux";
  }

  function serverIconId(item) {
    if (item.icon) {
      for (var i = 0; i < OS_ICONS.length; i++) {
        if (OS_ICONS[i][0] === item.icon) return item.icon;
      }
    }
    return osIconIdForOs(item.os);
  }

  function serverIconHtml(item) {
    var id = serverIconId(item);
    return HMIcons.svg(id ? "icon-os-" + id : "icon-monitor", "icon record-icon");
  }

  function serverIconBtnHtml(item) {
    return (
      "<button type=\"button\" class=\"os-icon-btn\" data-micon data-id=\"" +
      C.escapeHtml(item.id) +
      "\" title=\"更换系统图标\" aria-label=\"更换系统图标\">" +
      serverIconHtml(item) +
      "</button>"
    );
  }

  function openOsIconPicker(item, headBtn) {
    var manual = !!item.icon_manual;
    var cells = OS_ICONS.map(function (pair) {
      var active = manual && item.icon === pair[0];
      return (
        "<button type=\"button\" class=\"os-icon-cell" +
        (active ? " is-active" : "") +
        "\" data-os-icon=\"" +
        pair[0] +
        "\">" +
        HMIcons.svg("icon-os-" + pair[0], "icon record-icon") +
        "<span>" +
        pair[1] +
        "</span></button>"
      );
    }).join("");
    var autoId = osIconIdForOs(item.os);
    var body =
      "<p class=\"subtle manage-note\">" +
      (manual ? "当前是手动选的图标，自动检测不会覆盖" : "当前跟随系统，检测到新系统时自动换") +
      "</p>" +
      "<div class=\"os-icon-grid\">" +
      cells +
      "</div>" +
      "<button type=\"button\" class=\"os-icon-auto" +
      (manual ? "" : " is-active") +
      "\" data-os-icon=\"__auto__\">" +
      HMIcons.svg(autoId ? "icon-os-" + autoId : "icon-monitor", "icon record-icon") +
      "<span>跟随系统（自动）</span></button>";
    var ctrl = C.openManageDialog({ title: "系统图标", size: "sm", bodyHtml: body });
    ctrl.dialog.addEventListener("click", function (event) {
      var cell = event.target.closest("[data-os-icon]");
      if (!cell || cell.disabled) return;
      var pick = cell.getAttribute("data-os-icon");
      cell.disabled = true;
      C.api("PATCH", "/api/machines/" + encodeURIComponent(item.id), {
        icon: pick === "__auto__" ? null : pick,
      })
        .then(function (res) {
          if (res.data && res.data.ok && res.data.machine) {
            var updated = res.data.machine;
            state.items = state.items.map(function (entry) {
              return entry.id === updated.id ? updated : entry;
            });
            if (headBtn) headBtn.innerHTML = serverIconHtml(updated);
            C.toast("图标已更新");
            ctrl.close();
            render();
          } else {
            cell.disabled = false;
            C.toast((res.data && res.data.error) || "图标保存失败");
          }
        })
        .catch(function () {
          cell.disabled = false;
          C.toast("图标保存失败");
        });
    });
  }

  function card(kind, item, facts, actionsOverride) {
    // 云主机/云条目：地域来自探测（英文国家名，如 United States），副标题
    // 与「所在地」一样走国旗+中文国家名的渲染，不把英文原样摆出来。
    var lede = kind === "worker" ? item.description : kind === "server" ? "" : item.region ? locationText(item) : "";
    var id = C.escapeHtml(item.id);
    var actions = "";
    if (kind === "server") {
      actions += "<button type=\"button\" class=\"secondary\" data-mact=\"probe\" data-kind=\"server\" data-id=\"" + id + "\">同步</button>";
      actions += "<button type=\"button\" class=\"secondary\" data-mact=\"copyconfig\" data-kind=\"server\" data-id=\"" + id + "\">复制配置</button>";
    } else if (kind === "worker") {
      actions += "<button type=\"button\" class=\"secondary\" data-mact=\"wcopy\" data-kind=\"worker\" data-id=\"" + id + "\">复制配置</button>";
      actions += "<button type=\"button\" class=\"secondary\" data-mact=\"edit\" data-kind=\"worker\" data-id=\"" + id + "\">编辑</button>";
      actions += "<button type=\"button\" class=\"secondary\" data-mact=\"wsync\" data-kind=\"worker\" data-id=\"" + id + "\">同步</button>";
    } else if (actionsOverride !== undefined) {
      actions = actionsOverride;
    } else {
      actions += "<button type=\"button\" class=\"secondary\" data-mact=\"edit\" data-kind=\"" + kind + "\" data-id=\"" + id + "\">编辑</button>";
    }
    return C.record({
      id: item.id,
      iconHtml: kind === "server"
        ? serverIconHtml(item)
        : HMIcons.svg(kind === "worker" ? (item.platform === "vercel" ? "icon-vercel" : "icon-cloudflare") : "icon-monitor", "icon record-icon"),
      title: kind === "worker" ? item.name : deviceTitle(item),
      pill: kind === "worker" ? (item.platform === "vercel" ? "Vercel" : "Cloudflare") : kind === "host" ? connName(item) || undefined : undefined,
      pillHtml: kind === "server" ? serverBadgeHtml(item) : undefined,
      corner: C.statusPill(item.connection_id ? remoteStateOf(item) : item.status),
      lede: lede || "",
      facts: facts,
      actions: actions,
      manage: "machine:" + kind + ":" + item.id,
    });
  }


  var REGION_PLACES = [
    ["shanghai", "上海", "🇨🇳", "上海"],
    ["singapore", "新加坡", "🇸🇬", "新加坡"],
    ["hong kong", "香港", "🇭🇰", "香港"],
    ["china", "中国", "🇨🇳", "中国"],
    ["beijing", "北京", "🇨🇳", "北京"],
    ["shenzhen", "深圳", "🇨🇳", "深圳"],
    ["guangzhou", "广州", "🇨🇳", "广州"],
    ["tokyo", "东京", "🇯🇵", "东京"],
    ["japan", "日本", "🇯🇵", "日本"],
    ["osaka", "大阪", "🇯🇵", "大阪"],
    ["seoul", "首尔", "🇰🇷", "首尔"],
    ["korea", "韩国", "🇰🇷", "韩国"],
    ["taiwan", "台湾", "🇹🇼", "台湾"],
    ["taipei", "台北", "🇹🇼", "台北"],
    ["united states", "美国", "🇺🇸", "美国"],
    ["oregon", "俄勒冈", "🇺🇸", "俄勒冈"],
    ["virginia", "弗吉尼亚", "🇺🇸", "弗吉尼亚"],
    ["california", "加利福尼亚", "🇺🇸", "加利福尼亚"],
    ["germany", "德国", "🇩🇪", "德国"],
    ["frankfurt", "法兰克福", "🇩🇪", "法兰克福"],
    ["united kingdom", "英国", "🇬🇧", "英国"],
    ["london", "伦敦", "🇬🇧", "伦敦"],
    ["france", "法国", "🇫🇷", "法国"],
    ["paris", "巴黎", "🇫🇷", "巴黎"],
    ["canada", "加拿大", "🇨🇦", "加拿大"],
    ["australia", "澳大利亚", "🇦🇺", "澳大利亚"],
    ["sydney", "悉尼", "🇦🇺", "悉尼"],
    ["india", "印度", "🇮🇳", "印度"],
    ["mumbai", "孟买", "🇮🇳", "孟买"],
    ["netherlands", "荷兰", "🇳🇱", "荷兰"],
  ];

  function locationOf(item) {
    var region = String((item && item.region) || "").trim();
    if (!region) return null;
    var lower = region.toLowerCase();
    for (var i = 0; i < REGION_PLACES.length; i++) {
      var place = REGION_PLACES[i];
      if (lower.indexOf(place[0]) !== -1 || region.indexOf(place[1]) !== -1) {
        return { flag: place[2], label: place[3] };
      }
    }
    return { flag: "🌐", label: region };
  }

  // Plain-text form (callers escape as needed) and card-fact form.
  function locationText(item) {
    var loc = locationOf(item);
    return loc ? loc.flag + " " + loc.label : "—";
  }

  function locationFact(item) {
    var loc = locationOf(item);
    return loc ? loc.flag + " " + C.escapeHtml(loc.label) : "—";
  }

  // Server cards carry a flag + ISO country-code badge next to the name,
  // derived from the probed region (ip-api country names, English).
  var COUNTRY_CODES = [
    ["singapore", "新加坡", "🇸🇬", "SG"], ["hong kong", "香港", "🇭🇰", "HK"],
    ["china", "中国", "🇨🇳", "CN"], ["shanghai", "上海", "🇨🇳", "CN"],
    ["beijing", "北京", "🇨🇳", "CN"], ["shenzhen", "深圳", "🇨🇳", "CN"],
    ["guangzhou", "广州", "🇨🇳", "CN"], ["japan", "日本", "🇯🇵", "JP"],
    ["tokyo", "东京", "🇯🇵", "JP"], ["osaka", "大阪", "🇯🇵", "JP"],
    ["korea", "韩国", "🇰🇷", "KR"], ["seoul", "首尔", "🇰🇷", "KR"],
    ["taiwan", "台湾", "🇹🇼", "TW"], ["taipei", "台北", "🇹🇼", "TW"],
    ["united states", "美国", "🇺🇸", "US"], ["united kingdom", "英国", "🇬🇧", "GB"],
    ["germany", "德国", "🇩🇪", "DE"], ["france", "法国", "🇫🇷", "FR"],
    ["canada", "加拿大", "🇨🇦", "CA"], ["australia", "澳大利亚", "🇦🇺", "AU"],
    ["india", "印度", "🇮🇳", "IN"], ["netherlands", "荷兰", "🇳🇱", "NL"],
    ["russia", "俄罗斯", "🇷🇺", "RU"], ["brazil", "巴西", "🇧🇷", "BR"],
    ["indonesia", "印尼", "🇮🇩", "ID"], ["vietnam", "越南", "🇻🇳", "VN"],
    ["thailand", "泰国", "🇹🇭", "TH"], ["malaysia", "马来西亚", "🇲🇾", "MY"],
    ["philippines", "菲律宾", "🇵🇭", "PH"], ["italy", "意大利", "🇮🇹", "IT"],
    ["spain", "西班牙", "🇪🇸", "ES"], ["poland", "波兰", "🇵🇱", "PL"],
    ["sweden", "瑞典", "🇸🇪", "SE"], ["norway", "挪威", "🇳🇴", "NO"],
    ["finland", "芬兰", "🇫🇮", "FI"], ["denmark", "丹麦", "🇩🇰", "DK"],
    ["austria", "奥地利", "🇦🇹", "AT"], ["switzerland", "瑞士", "🇨🇭", "CH"],
    ["ireland", "爱尔兰", "🇮🇪", "IE"], ["israel", "以色列", "🇮🇱", "IL"],
    ["turkey", "土耳其", "🇹🇷", "TR"], ["ukraine", "乌克兰", "🇺🇦", "UA"],
    ["south africa", "南非", "🇿🇦", "ZA"], ["mexico", "墨西哥", "🇲🇽", "MX"],
    ["argentina", "阿根廷", "🇦🇷", "AR"], ["chile", "智利", "🇨🇱", "CL"],
    ["new zealand", "新西兰", "🇳🇿", "NZ"], ["pakistan", "巴基斯坦", "🇵🇰", "PK"],
    ["bangladesh", "孟加拉", "🇧🇩", "BD"], ["egypt", "埃及", "🇪🇬", "EG"],
    ["saudi arabia", "沙特", "🇸🇦", "SA"], ["united arab emirates", "阿联酋", "🇦🇪", "AE"],
    ["iran", "伊朗", "🇮🇷", "IR"], ["kazakhstan", "哈萨克斯坦", "🇰🇿", "KZ"],
    ["myanmar", "缅甸", "🇲🇲", "MM"], ["cambodia", "柬埔寨", "🇰🇭", "KH"],
    ["laos", "老挝", "🇱🇦", "LA"], ["nepal", "尼泊尔", "🇳🇵", "NP"],
    ["sri lanka", "斯里兰卡", "🇱🇰", "LK"], ["mongolia", "蒙古", "🇲🇳", "MN"]
  ];

  function serverBadgeHtml(item) {
    var region = String((item && item.region) || "").trim();
    if (!region) return undefined;
    var lower = region.toLowerCase();
    for (var i = 0; i < COUNTRY_CODES.length; i++) {
      var row = COUNTRY_CODES[i];
      if (lower.indexOf(row[0]) !== -1 || region.indexOf(row[1]) !== -1) {
        return "<span class=\"flag-big\">" + row[2] + "</span>" + C.escapeHtml(row[1]);
      }
    }
    return undefined;
  }

  
  function cardFor(uiKind, item) {
    if (uiKind === "worker") {
      var facts = [];
      if (item.platform === "vercel") {
        if (item.team_id) facts.push(["Team ID", C.escapeHtml(item.team_id)]);
        facts.push(["项目总量", workerStatSpan(item, "projects")]);
        facts.push(["域名数量", workerStatSpan(item, "vdomains")]);
        facts.push(["最近部署", workerStatSpan(item, "deploy")]);
      } else {
        facts.push(["Workers 总量", workerStatSpan(item, "workers")]);
        facts.push(["Workers 用量", workerStatSpan(item, "requests")]);
        facts.push(["D1 数据库", workerStatSpan(item, "d1")]);
        facts.push(["域名数量", workerStatSpan(item, "zones")]);
      }
      facts.push(["更新时间", C.escapeHtml(C.formatMinute(item.updated_at) || "—")]);
      return card("worker", item, facts);
    }
    if (uiKind === "server") {
      return card("server", item, [
        ["主机名", C.escapeHtml(item.hostname || "尚未检测")],
        ["主机 IP", item.ip ? "<span class=\"copy-text\" tabindex=\"0\" role=\"button\" data-copy=\"" + C.escapeHtml(item.ip) + "\" data-label=\"" + C.escapeHtml(item.ip) + "\" title=\"点击复制\">" + C.escapeHtml(item.ip) + "</span>" : "未填写"],
        ["规格", C.escapeHtml(item.spec || "—")],
        ["系统", C.escapeHtml(item.os || "尚未检测")],
      ]);
    }
    if (item.connection_id) {
      var connFacts = [
        ["主机名", C.escapeHtml(item.name || "—")],
        ["所在地", locationFact(item)],
        ["规格", C.escapeHtml(item.spec || "未同步")],
        ["系统", C.escapeHtml(item.os || "—")],
      ];
      var pw = powerFor(item);
      var pid = C.escapeHtml(item.id);
      var quick =
        (pw.action
          ? "<button type=\"button\" class=\"secondary\" data-mpower=\"" + pw.action + "\" data-id=\"" + pid + "\">" + pw.label + "</button>"
          : "<button type=\"button\" class=\"secondary\" disabled>" + pw.label + "</button>") +
        "<button type=\"button\" class=\"secondary\" data-mports data-id=\"" + pid + "\">端口转发</button>" +
        "<button type=\"button\" class=\"secondary\" data-mkeep data-id=\"" + pid + "\">保活</button>" +
        "<button type=\"button\" class=\"secondary\" data-msync data-id=\"" + pid + "\">同步</button>";
      return card(uiKind, item, connFacts, quick);
    }
    var facts = [
      ["主机名", C.escapeHtml(item.name || "—")],
      ["所在地", locationFact(item)],
      ["规格", C.escapeHtml(item.spec || "—")],
      ["系统", C.escapeHtml(item.os || "—")],
    ];
    return card(uiKind, item, facts);
  }

  // 分组头不再放按钮：分组的排序/改名/删除/新建统一走页头「分组管理」
  // 按钮打开的 C.openGroupManager 面板，管 scope=machines 共用分组池。
  // 删除仍走 deleteGroupFlow（内含 askConfirm 二次确认，文案不变），
  // 面板把确认槽元素传给它作锚点。
  function machineGroupCounts() {
    var counts = {};
    state.groups.forEach(function (g) {
      counts[g.id] = g.member_count || 0;
    });
    return counts;
  }

  function openMachineGroupManager(btn) {
    C.openGroupManager({
      anchor: btn,
      groups: state.groups,
      counts: machineGroupCounts(),
      onCreate: function () { openGroupDialog(null); },
      onRename: function (group) { openGroupDialog(group); },
      onDelete: function (group, slot) { deleteGroupFlow(group, slot); },
      onReorder: function (ids) {
        C.api("POST", "/api/groups/reorder", { scope: "machines", ids: ids })
          .then(function () { load(); })
          .catch(function () { load(); });
      },
      onSettled: function () {
        return { groups: state.groups, counts: machineGroupCounts() };
      },
    });
  }

  function listSection(uiKind, title, unit) {
    if (!state.loaded) return C.section(title, "", C.emptyState("正在加载", ""));
    if (state.loadError) return C.section(title, "", '<p class="callout danger" role="alert">' + C.escapeHtml(state.loadError) + "</p>");
    return C.groupedSections({
      groups: state.groups,
      items: byKind(uiKind),
      groupOf: function (item) { return item.group_id || null; },
      renderItem: function (item) { return cardFor(uiKind, item); },
      cardGrid: true,
      emptyTitle: "暂无内容",
      emptyText: "点上方按钮添加",
      emptyGroupText: "添加或编辑条目时选择这个分组即可归入",
    });
  }

  function render() {
    var serverHtml =
      "<div class=\"stack\">" +
      listSection("server", "服务器", "台") +
      "</div>";
    var hostHtml =
      "<div class=\"stack\">" +
      listSection("host", "云主机", "台") +
      C.section("已释放", "", C.emptyState("没有已释放的云主机", "")) +
      "</div>";
    var workerHtml =
      "<div class=\"stack\">" +
      listSection("worker", "边缘计算", "个") +
      "</div>";
    var misubHtml = activeTab === "proxy" ? "<div class=\"stack\">" + renderMisub() + "</div>" : "";
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      '<button class="page-tab" type="button" role="tab" data-tab="servers" aria-selected="' +
      (activeTab === "servers" ? "true" : "false") +
      '">服务器</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="hosts" aria-selected="' +
      (activeTab === "hosts" ? "true" : "false") +
      '">云主机</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="edge" aria-selected="' +
      (activeTab === "edge" ? "true" : "false") +
      '">边缘计算</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="proxy" aria-selected="' +
      (activeTab === "proxy" ? "true" : "false") +
      '">代理</button>' +
      "</div>" +
      '<div class="page-head-actions">' +
      (activeTab === "proxy"
        ? state.misubMetaLoaded
          ? (misubActiveConn()
              ? misubSyncButtonHtml("secondary add-group-button")
              : "") +
            '<button type="button" class="secondary add-group-button" data-misub-connections>服务商设置</button>' +
            '<button type="button" class="add-button misub-add-conn" data-misub-add aria-label="添加数据源" title="添加数据源"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button>'
          : ""
        : (activeTab === "hosts" ? '<button type="button" class="secondary add-group-button" data-providers>服务商</button>' : "") +
          '<button type="button" class="secondary add-group-button" data-add-group>分组管理</button>' +
          (activeTab === "servers"
            ? '<button type="button" class="add-button" data-add="server" aria-label="添加服务器" title="添加服务器"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button>'
            : activeTab === "hosts"
              ? '<button type="button" class="add-button" data-add="host" aria-label="添加云主机" title="添加云主机"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button>'
              : '<button type="button" class="add-button edge-add-conn" data-add="worker" aria-label="添加服务商" title="添加服务商"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button>')) +
      "</div></div>";
    mountPage(
      C.layout(
        head +
          "<div data-panel=\"servers\"" + (activeTab === "servers" ? "" : " hidden") + ">" + serverHtml + "</div>" +
          "<div data-panel=\"hosts\"" + (activeTab === "hosts" ? "" : " hidden") + ">" + hostHtml + "</div>" +
          "<div data-panel=\"edge\"" + (activeTab === "edge" ? "" : " hidden") + ">" + workerHtml + "</div>" +
          "<div data-panel=\"proxy\"" + (activeTab === "proxy" ? "" : " hidden") + ">" + misubHtml + "</div>"
      )
    );
  }

  function load() {
    var machinesReq = C.api("GET", "/api/machines");
    var connsReq = C.api("GET", "/api/machines/providers").catch(function () { return { data: {} }; });
    var groupsReq = C.api("GET", "/api/groups?scope=machines").catch(function () { return { data: {} }; });
    // 进入页面只取连接元信息，不出站；快照等代理页签激活后再拉。
    var misubReq = C.api("GET", "/api/misub?meta=1")
      .then(function (res) { applyMisubMeta(res); })
      .catch(function () {
        state.misubMetaLoaded = true;
        state.misubMeta = null;
        state.misubError = "MiSub 读取失败";
      });
    return Promise.all([machinesReq, connsReq, groupsReq, misubReq])
      .then(function (results) {
        var res = results[0];
        var connRes = results[1];
        var groupsRes = results[2];
        state.loaded = true;
        if (res.data && res.data.ok) {
          state.items = res.data.machines || [];
          state.loadError = "";
        } else {
          state.loadError = (res.data && res.data.error) || "云主机数据读取失败";
        }
        if (connRes.data && connRes.data.ok) state.connections = connRes.data.connections || [];
        if (groupsRes.data && groupsRes.data.ok) state.groups = groupsRes.data.groups || [];
        render();
        refreshConnPanel();
        maybeLoadMisubSnapshot();
        scheduleProbeRefresh();
        fillWorkerStats();
      })
      .catch(function () {
        state.loaded = true;
        state.loadError = "云主机数据读取失败";
        if (!state.misubMetaLoaded) {
          state.misubMetaLoaded = true;
          state.misubMeta = null;
        }
        render();
        maybeLoadMisubSnapshot();
      });
  }

  // 添加与编辑共用同一套字段构建；item 为空是添加，传入条目是编辑并预填。
  // 状态、心跳、版本是运行态字段，不在表单里，编辑时保持不变；
  // API 令牌与服务器 SSH 凭据都由 openItemDialog 打开后经 reveal 取回
  // 预填（见该函数内的 serverSecretOriginal / workerTokenOriginal），
  // 提交时与预填原值相同不发该字段，清空也不发。
  function workerPlatformFields(platform, v, editing) {
    v = v || {};
    var tokenField =
      "<label>API 令牌<input name=\"api_token\" type=\"text\" data-secret-input maxlength=\"16384\" autocomplete=\"off\" placeholder=\"" +
      (editing ? "清空表示不修改" : platform === "vercel" ? "有项目读取权限的 Vercel 令牌" : "有 Workers 读取权限的令牌") +
      "\" /></label>";
    if (platform === "vercel") {
      return (
        tokenField +
        "<label>Team ID（选填）<input name=\"team_id\" maxlength=\"64\" autocomplete=\"off\" placeholder=\"团队账号才需要，个人账号留空\" value=\"" +
        C.escapeHtml(v.team_id || "") +
        "\" /></label>"
      );
    }
    return (
      "<label>Cloudflare 账号 ID<input name=\"cf_account_id\" maxlength=\"64\" autocomplete=\"off\" value=\"" +
      C.escapeHtml(v.cf_account_id || "") +
      "\" /></label>" +
      tokenField
    );
  }

  function itemFields(kind, item) {
    var v = item || {};
    var nameField = "<label>名称<input name=\"name\" maxlength=\"60\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.name || "") + "\" /></label>";
    if (kind === "server") {
      return (
        nameField +
        "<label>备注<input name=\"note\" maxlength=\"200\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.note || "") + "\" /></label>" +
        "<label>主机名<input name=\"hostname\" maxlength=\"60\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.hostname || "") + "\" /></label>" +
        "<label>系统<input name=\"os\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"例如 Debian 12\" value=\"" + C.escapeHtml(v.os || "") + "\" /></label>" +
        "<label>主机 IP<input name=\"ip\" maxlength=\"64\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.ip || "") + "\" /></label>" +
        "<label>地域<input name=\"lede\" maxlength=\"30\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.region || "") + "\" /></label>" +
        "<label>配置<input name=\"spec\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"例如 2 核 / 4 GB / 40 GB\" value=\"" + C.escapeHtml(v.spec || "") + "\" /></label>" +
        "<label>SSH 地址<input name=\"ssh_host\" maxlength=\"120\" autocomplete=\"off\" placeholder=\"留空时用主机 IP\" value=\"" + C.escapeHtml(v.ssh_host || "") + "\" /></label>" +
        "<label>SSH 端口<input name=\"ssh_port\" type=\"number\" min=\"1\" max=\"65535\" value=\"" + (v.ssh_port != null ? v.ssh_port : 22) + "\" /></label>" +
        "<label>SSH 用户名<input name=\"ssh_user\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"" + (item ? "留空表示不修改" : "例如 root") + "\" /></label>" +
        "<label>SSH 密码或私钥<textarea name=\"ssh_secret\" data-secret-input rows=\"3\" maxlength=\"16384\" placeholder=\"" + (item ? "留空表示不修改" : "密码或私钥") + "\"></textarea></label>"
      );
    }
    if (kind === "host") {
      return (
        nameField +
        "<label>备注<input name=\"note\" maxlength=\"200\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.note || "") + "\" /></label>" +
        "<label>地域<input name=\"lede\" maxlength=\"30\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.region || "") + "\" /></label>" +
        "<label>规格<input name=\"spec\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"例如 2 核 / 4 GB / 40 GB\" value=\"" + C.escapeHtml(v.spec || "") + "\" /></label>" +
        "<label>厂商<input name=\"vendor\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"例如 Vultr\" value=\"" + C.escapeHtml(v.vendor || "") + "\" /></label>" +
        "<label>接入方式备注<textarea name=\"access_note\" rows=\"2\" maxlength=\"200\" placeholder=\"例如 厂商面板开机，密钥在保险库\">" + C.escapeHtml(v.access_note || "") + "</textarea></label>" +
        "<label>绑定<input name=\"binding\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"例如 值守（留空为未绑定）\" value=\"" + C.escapeHtml(item ? v.binding || "" : "") + "\" /></label>" +
        "<label>分组" + C.groupSelect("group_id", state.groups, v.group_id || "") + "</label>"
      );
    }
    var platform = v.platform === "vercel" ? "vercel" : "cloudflare";
    return (
      nameField +
      "<label>说明<input name=\"lede\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"例如 本控制面\" value=\"" + C.escapeHtml(v.description || "") + "\" /></label>" +
      "<div class=\"auth-type\"><span>平台</span>" +
      "<div class=\"page-tabs auth-tabs\" role=\"tablist\" aria-label=\"平台\">" +
      "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-wplatform=\"cloudflare\" aria-selected=\"" + (platform === "cloudflare" ? "true" : "false") + "\"" + (item ? " disabled" : "") + ">Workers</button>" +
      "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-wplatform=\"vercel\" aria-selected=\"" + (platform === "vercel" ? "true" : "false") + "\"" + (item ? " disabled" : "") + ">Vercel</button>" +
      "</div>" +
      "<input type=\"hidden\" name=\"platform\" value=\"" + platform + "\" />" +
      "</div>" +
      "<div data-worker-fields>" + workerPlatformFields(platform, v, !!item) + "</div>" +
      "<label>分组" + C.groupSelect("group_id", state.groups, v.group_id || "") + "</label>"
    );
  }

  function openItemDialog(kind, item) {
    var editing = !!item;
    // 编辑服务器时经 reveal 取回的当前 SSH 凭据原文：预填展示用，也用来
    // 判断提交时字段有没有真改动。
    var serverSecretOriginal = null;
    // 编辑边缘账号时经 reveal 取回的当前 API 令牌原文，用途同上。
    var workerTokenOriginal = null;
    var dlg = C.openFormDialog({
      title: (editing ? "编辑" : "添加") + TITLE_FOR[kind],
      bodyHtml: (editing && ((kind === "server" && item.has_ssh_secret) ||
        (kind === "worker" && item.has_api_token)) ? C.credentialNotice() : "") + itemFields(kind, item),
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (ctrl) {
        var name = C.val(ctrl, "name");
        if (!name) { ctrl.setError("请填写名称"); return; }
        var payload;
        if (kind === "server") {
          payload = {
            name: name,
            note: C.val(ctrl, "note"),
            hostname: C.val(ctrl, "hostname"),
            os: C.val(ctrl, "os"),
            ip: C.val(ctrl, "ip"),
            region: C.val(ctrl, "lede"),
            spec: C.val(ctrl, "spec") || "未填写配置",
            ssh_host: C.val(ctrl, "ssh_host"),
            ssh_port: Number(C.val(ctrl, "ssh_port")) || 22,
          };
          var sshUser = C.val(ctrl, "ssh_user");
          if (sshUser) payload.ssh_user = sshUser;
          var secret = C.val(ctrl, "ssh_secret");
          // 与预填原值相同视为没改，不提交（保持「不修改」语义）。
          if (secret && secret !== serverSecretOriginal && secret !== (serverSecretOriginal || "").trim()) payload.ssh_secret = secret;
        } else if (kind === "host") {
          payload = {
            name: name,
            note: C.val(ctrl, "note"),
            region: C.val(ctrl, "lede"),
            spec: C.val(ctrl, "spec") || "未填写规格",
            vendor: C.val(ctrl, "vendor"),
            access_note: C.val(ctrl, "access_note"),
            binding: C.val(ctrl, "binding"),
            group_id: C.val(ctrl, "group_id") || null,
          };
        } else {
          var platform = C.val(ctrl, "platform") || "cloudflare";
          payload = {
            name: name,
            description: C.val(ctrl, "lede"),
            platform: platform,
            group_id: C.val(ctrl, "group_id") || null,
          };
          if (platform === "vercel") payload.team_id = C.val(ctrl, "team_id");
          else payload.cf_account_id = C.val(ctrl, "cf_account_id");
          var token = C.val(ctrl, "api_token");
          // 与预填原值相同视为没改，不提交（保持「不修改」语义）。
          if (token && token !== workerTokenOriginal && token !== (workerTokenOriginal || "").trim()) payload.api_token = token;
        }
        ctrl.setBusy(true);
        var request = editing
          ? C.api("PATCH", "/api/machines/" + encodeURIComponent(item.id), payload)
          : C.api("POST", "/api/machines", Object.assign({ kind: API_KIND[kind] }, payload));
        request
          .then(function (res) {
            ctrl.setBusy(false);
            if (!res.data || !res.data.ok) {
              ctrl.setError((res.data && res.data.error) || "保存失败，请重试");
              return;
            }
            if (kind === "worker" && item && payload.api_token) delete workerTokens[item.id];
            ctrl.close();
            load();
          })
          .catch(function () {
            ctrl.setBusy(false);
            ctrl.setError("网络异常，请重试");
          });
      },
    });
    if (editing && kind === "server" && item.has_ssh_secret) {
      C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/reveal")
        .then(function (res) {
          var value = res.data && res.data.ok && res.data.reveal ? res.data.reveal.secret : null;
          if (typeof value !== "string" || !value) return;
          serverSecretOriginal = value;
          var field = dlg.form.querySelector('[name="ssh_secret"]');
          if (field && !field.value) field.value = value;
        })
        .catch(function () {});
    }
    if (editing && kind === "worker" && item.has_api_token) {
      C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/reveal")
        .then(function (res) {
          var value = res.data && res.data.ok && res.data.reveal ? res.data.reveal.secret : null;
          if (typeof value !== "string" || !value) return;
          workerTokenOriginal = value;
          var field = dlg.form.querySelector('[name="api_token"]');
          if (field && !field.value) field.value = value;
        })
        .catch(function () {});
    }
    if (kind === "worker" && !editing) {
      dlg.form.addEventListener("click", function (event) {
        var tab = event.target.closest("[data-wplatform]");
        if (!tab || tab.disabled) return;
        var platform = tab.getAttribute("data-wplatform");
        dlg.form.querySelectorAll("[data-wplatform]").forEach(function (b) {
          b.setAttribute("aria-selected", b === tab ? "true" : "false");
        });
        var hidden = dlg.form.querySelector("[name=\"platform\"]");
        if (hidden) hidden.value = platform;
        var box = dlg.form.querySelector("[data-worker-fields]");
        if (box) box.innerHTML = workerPlatformFields(platform, null, false);
      });
    }
  }

  // ---- 服务器：极简表单（IP / 用户名 / 认证二选一 / 备注）+ 真探活 ----

  function probeFactsRows(item) {
    var rows = [
      ["主机名", item.hostname || "尚未检测"],
      ["系统", item.os || "尚未检测"],
      ["内核", item.kernel || "尚未检测"],
      ["架构", item.arch || "尚未检测"],
      ["所属地区", locationText(item)],
      ["最近同步", item.probe_at ? C.formatMinute(item.probe_at) || "—" : "尚未同步"],
    ];
    if (item.host_fingerprint) rows.push(["主机指纹", item.host_fingerprint]);
    if (item.probe_status === "error" && item.probe_error) rows.push(["失败原因", item.probe_error]);
    return rows.map(function (row) { return [row[0], C.escapeHtml(String(row[1]))]; });
  }

  // 列表打开后服务端会经 waitUntil 对过期服务器后台补测；若本页有这类
  // 条目，8 秒后静默重拉一次，让补测结果自己浮现（只排一次，不轮询）。
  var probeRefreshTimer = null;
  function scheduleProbeRefresh() {
    if (probeRefreshTimer) return;
    var now = Date.now();
    var stale = state.items.some(function (item) {
      return item.kind === "server" && item.has_ssh_secret && (item.probe_at == null || now - item.probe_at > 10 * 60 * 1000);
    });
    if (!stale) return;
    probeRefreshTimer = setTimeout(function () {
      probeRefreshTimer = null;
      load();
    }, 8000);
  }

  function probeServer(item, btn) {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "同步中…";
    }
    function restoreBtn() {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "同步";
      }
    }
    C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/probe")
      .then(function (res) {
        var probe = res.data && res.data.probe;
        var ok = !!(res.data && res.data.ok && probe && probe.ok);
        return load().then(function () {
          var fresh = null;
          state.items.forEach(function (entry) { if (entry.id === item.id) fresh = entry; });
          var name = deviceTitle(fresh || item);
          if (ok) C.toast("同步完成：「" + name + "」运行中");
          else C.toast("同步失败：「" + name + "」" + ((probe && probe.error) || (fresh && fresh.probe_error) || (res.data && res.data.error) || "连接失败"));
          restoreBtn();
        });
      })
      .catch(function () {
        load();
        C.toast("同步失败：「" + deviceTitle(item) + "」网络异常");
        restoreBtn();
      });
  }

  // 认证方式二选一：只渲染选中方式的输入框，另一个不出现在 DOM 里。
  function secretFieldHtml(authType, editing) {
    if (authType === "key") {
      return "<label>私钥<textarea name=\"ssh_secret\" data-secret-input rows=\"5\" maxlength=\"16384\" autocomplete=\"off\" placeholder=\"" + (editing ? "留空表示不修改" : "粘贴 OpenSSH 或 PEM 私钥") + "\"></textarea></label>";
    }
    return "<label>密码<input name=\"ssh_secret\" type=\"text\" data-secret-input maxlength=\"16384\" autocomplete=\"off\" placeholder=\"" + (editing ? "留空表示不修改" : "SSH 登录密码") + "\" /></label>";
  }

  function serverFields(item) {
    var v = item || {};
    var authType = v.auth_type === "key" ? "key" : "password";
    var html = "";
    if (item) html += C.record({ id: item.id, title: "服务器信息", facts: probeFactsRows(item) });
    html +=
      '<div class="form-cols-2">' +
      "<label>IP<input name=\"ip\" maxlength=\"120\" autocomplete=\"off\" placeholder=\"例如 203.0.113.10\" value=\"" + C.escapeHtml(v.ip || "") + "\" /></label>" +
      "<label>用户名<input name=\"ssh_user\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"" + (item ? "留空表示不修改" : "例如 root") + "\" /></label>" +
      "</div>" +
      "<div class=\"auth-type\"><span>认证方式</span>" +
      "<div class=\"page-tabs auth-tabs\" role=\"tablist\" aria-label=\"认证方式\">" +
      "<button type=\"button\" class=\"page-tab\" data-auth=\"password\" aria-selected=\"" + (authType === "password") + "\">密码</button>" +
      "<button type=\"button\" class=\"page-tab\" data-auth=\"key\" aria-selected=\"" + (authType === "key") + "\">密钥</button>" +
      "</div><input type=\"hidden\" name=\"auth_type\" value=\"" + authType + "\" /></div>" +
      "<div data-secret-slot>" + secretFieldHtml(authType, !!item) + "</div>" +
      "<label>备注<input name=\"note\" maxlength=\"200\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.note || "") + "\" /></label>" +
      "<details><summary>高级</summary>" +
      "<label>SSH 端口<input name=\"ssh_port\" type=\"number\" min=\"1\" max=\"65535\" value=\"" + (v.ssh_port != null ? v.ssh_port : 22) + "\" /></label>" +
      "<label>SSH 地址<input name=\"ssh_host\" maxlength=\"120\" autocomplete=\"off\" placeholder=\"留空时用 IP\" value=\"" + C.escapeHtml(v.ssh_host || "") + "\" /></label>" +
      "<label>分组" + C.groupSelect("group_id", state.groups, v.group_id || "") + "</label>" +
      "</details>";
    return html;
  }

  function openServerDialog(item) {
    var editing = !!item;
    // 编辑时经 reveal 取回的当前 SSH 凭据原文：预填展示用，也用来判断
    // 提交时字段有没有真改动（认证方式切换重渲染字段后按它回填）。
    var serverSecretOriginal = null;
    var ctrl = C.openFormDialog({
      title: (editing ? "编辑" : "添加") + "服务器",
      bodyHtml: (editing && item.has_ssh_secret ? C.credentialNotice() : "") + serverFields(item),
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (c) {
        var ip = C.val(c, "ip");
        var authInput = c.form.querySelector("[name=\"auth_type\"]");
        var authType = authInput && authInput.value === "key" ? "key" : "password";
        var secret = C.val(c, "ssh_secret");
        var sshUser = C.val(c, "ssh_user");
        if (!editing) {
          if (!ip) { c.setError("请填写 IP"); return; }
          if (!sshUser) { c.setError("请填写用户名"); return; }
          if (!secret) { c.setError(authType === "key" ? "请粘贴私钥" : "请填写密码"); return; }
        }
        var payload = { auth_type: authType, note: C.val(c, "note"), ssh_port: Number(C.val(c, "ssh_port")) || 22 };
        payload.group_id = C.val(c, "group_id") || null;
        if (ip) payload.ip = ip;
        payload.ssh_host = C.val(c, "ssh_host") || ip;
        if (sshUser) payload.ssh_user = sshUser;
        // 与预填原值相同视为没改，不提交（保持「不修改」语义）。
        if (secret && secret !== serverSecretOriginal && secret !== (serverSecretOriginal || "").trim()) payload.ssh_secret = secret;
        c.setBusy(true);
        var request = editing
          ? C.api("PATCH", "/api/machines/" + encodeURIComponent(item.id), payload)
          : C.api("POST", "/api/machines", Object.assign({ kind: "server" }, payload));
        request
          .then(function (res) {
            c.setBusy(false);
            if (!res.data || !res.data.ok) {
              c.setError((res.data && res.data.error) || "保存失败，请重试");
              return;
            }
            c.close();
            if (!editing && res.data.machine && res.data.machine.id) {
              var created = res.data.machine;
              load().then(function () { probeServer(created, null); });
            } else {
              load();
            }
          })
          .catch(function () {
            c.setBusy(false);
            c.setError("网络异常，请重试");
          });
      },
    });
    function fillServerSecret() {
      if (serverSecretOriginal == null) return;
      var field = ctrl.form.querySelector('[name="ssh_secret"]');
      if (field && !field.value) field.value = serverSecretOriginal;
    }
    if (editing && item.has_ssh_secret) {
      C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/reveal")
        .then(function (res) {
          var value = res.data && res.data.ok && res.data.reveal ? res.data.reveal.secret : null;
          if (typeof value !== "string" || !value) return;
          serverSecretOriginal = value;
          fillServerSecret();
        })
        .catch(function () {});
    }
    var slot = ctrl.form.querySelector("[data-secret-slot]");
    ctrl.form.addEventListener("click", function (event) {
      var t = event.target && event.target.closest ? event.target.closest("[data-auth]") : null;
      if (!t || !slot) return;
      var next = t.getAttribute("data-auth") === "key" ? "key" : "password";
      var hidden = ctrl.form.querySelector("[name=\"auth_type\"]");
      if (hidden) hidden.value = next;
      ctrl.form.querySelectorAll("[data-auth]").forEach(function (b) {
        b.setAttribute("aria-selected", b === t ? "true" : "false");
      });
      slot.innerHTML = secretFieldHtml(next, editing);
      fillServerSecret();
    });
  }

  // ---- 分组（全板块共用一个池，scope=machines） ----

  function openGroupDialog(group) {
    var editing = !!group;
    C.openFormDialog({
      title: editing ? "分组改名" : "添加分组",
      bodyHtml: "<label>分组名<input name=\"name\" maxlength=\"64\" autocomplete=\"off\" value=\"" + (editing ? C.escapeHtml(group.name) : "") + "\" /></label>",
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (ctrl) {
        var name = C.val(ctrl, "name");
        if (!name) { ctrl.setError("请填写分组名"); return; }
        ctrl.setBusy(true);
        var request = editing
          ? C.api("PATCH", "/api/groups/" + encodeURIComponent(group.id), { name: name })
          : C.api("POST", "/api/groups", { scope: "machines", name: name });
        request
          .then(function (res) {
            ctrl.setBusy(false);
            if (!res.data || !res.data.ok) { ctrl.setError((res.data && res.data.error) || "保存失败，请重试"); return; }
            ctrl.close();
            load();
          })
          .catch(function () { ctrl.setBusy(false); ctrl.setError("网络异常，请重试"); });
      },
    });
  }

  function deleteGroupFlow(group, anchor) {
    C.askConfirm({
      anchor: anchor,
      title: "删除分组",
      text: "「" + group.name + "」组内条目会回到未分组，不会被删除",
      confirmLabel: "删除分组",
      danger: true,
    }).then(function (yes) {
      if (!yes) return;
      C.api("DELETE", "/api/groups/" + encodeURIComponent(group.id)).then(function (res) {
        if (res.data && res.data.ok) load();
      });
    });
  }

  function openGroupMoveDialog(item) {
    C.openFormDialog({
      title: "设置分组",
      bodyHtml: "<label>分组" + C.groupSelect("group_id", state.groups, item.group_id || "") + "</label>",
      submitLabel: "保存",
      onSubmit: function (ctrl) {
        ctrl.setBusy(true);
        C.api("PATCH", "/api/machines/" + encodeURIComponent(item.id), { group_id: C.val(ctrl, "group_id") || null })
          .then(function (res) {
            ctrl.setBusy(false);
            if (!res.data || !res.data.ok) { ctrl.setError((res.data && res.data.error) || "保存失败，请重试"); return; }
            ctrl.close();
            C.closeCurrentOverlay();
            load();
          })
          .catch(function () { ctrl.setBusy(false); ctrl.setError("网络异常，请重试"); });
      },
    });
  }

  // ---- 云主机：服务商连接（第二阶段） ----

  function connectionAction(conn, act, btn) {
    btn.disabled = true;
    var original = btn.textContent;
    btn.textContent = act === "sync" ? "正在同步…" : "正在测试…";
    C.api("POST", "/api/machines/providers/" + encodeURIComponent(conn.id) + "/" + act)
      .then(function (res) {
        var failed = !res.data || !res.data.ok;
        if (connPanelState) {
          var text = failed
            ? (res.data && res.data.error) || (act === "sync" ? "同步失败" : "测试失败")
            : act === "sync"
              ? "已同步，更新 " + (res.data.updated || 0) + " 台"
              : "测试成功";
          if (act === "test") connPanelState.testNotice = { text: text, error: failed };
          else connPanelState.notice = { text: text, error: failed };
          connPanelState.devicesStale = !failed;
        }
        return load();
      })
      .catch(function () {
        setConnStatus("网络异常，请重试", true);
      })
      .then(function () {
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = original;
        }
      });
  }

  function deleteConnection(conn, anchor) {
    var mount = connPanelCtrl && connPanelCtrl.dialog.open && connPanelCtrl.confirmSlot ? connPanelCtrl.confirmSlot : anchor;
    C.askConfirm({
      anchor: mount,
      title: "删除服务商连接",
      text: "删除「" + conn.name + "」后，已接入的设备保留为普通云主机条目，不会被删除",
      confirmLabel: "删除连接",
      danger: true,
    }).then(function (yes) {
      if (!yes) return;
      C.api("DELETE", "/api/machines/providers/" + encodeURIComponent(conn.id)).then(function (res) {
        if (!res.data || !res.data.ok) {
          setConnStatus((res.data && res.data.error) || "删除连接失败，连接仍保留", true);
          return;
        }
        if (connPanelState) {
          if (connPanelState.selectedId === conn.id) {
            connPanelState.selectedId = "";
            connPanelState.devices = null;
            connPanelState.devicesError = "";
            connPanelState.devicesLoading = false;
            connPanelState.testNotice = null;
          }
          connPanelState.devicesStale = false;
          connPanelState.notice = { text: "连接已删除，已接入的设备仍留在云主机列表", error: false };
        }
        load();
      }).catch(function () {
        setConnStatus("网络异常，请重试", true);
      });
    });
  }

  function openCloudAliasDialog(item) {
    var body =
      '<form id="machine-note-form" class="form-grid" novalidate>' +
      "<label>主机备注<input name=\"note\" maxlength=\"120\" autocomplete=\"off\" placeholder=\"填了之后，卡片标题显示备注\" value=\"" +
      C.escapeHtml(item.note || "") +
      '\" /></label>' +
      '<label>分组<select name="group_id">' +
      groupOptions(item.group_id || "") +
      "</select></label>" +
      '<p class="subtle">主机名称：' +
      C.escapeHtml(item.remote_name || item.name) +
      "（由服务商自动同步，不能手动改）</p></form>";
    var ctrl = C.openFormDialog({
      title: "编辑备注",
      bodyHtml: body,
      submitLabel: "保存",
      onSubmit: function () {
        var form = ctrl.form.querySelector("#machine-note-form");
        var data = new FormData(form);
        return C.api("PATCH", "/api/machines/" + encodeURIComponent(item.id), {
          note: String(data.get("note") || "").trim(),
          group_id: String(data.get("group_id") || ""),
        }).then(function (res) {
          if (res.data && res.data.ok) {
            C.toast("已保存");
            load();
            return true;
          }
          throw new Error((res.data && res.data.error) || "保存失败");
        });
      },
    });
  }

  function wizardConfigFields(provider) {
    return (
      "<label>API 密钥<input data-wiz-field=\"apiKey\" type=\"text\" data-secret-input maxlength=\"500\" autocomplete=\"off\" placeholder=\"InstaBox 的 API Key\" /></label>" +
      "<details><summary>高级</summary><label>接口地址<input data-wiz-field=\"endpoint\" maxlength=\"300\" autocomplete=\"off\" placeholder=\"留空用官方地址 api.instabox.sh\" /></label></details>"
    );
  }

  // ---- 接入设备快捷功能：电源 / 端口转发 / 保活 ----

  function syncMachine(btn) {
    var id = btn.getAttribute("data-id");
    btn.disabled = true;
    var oldText = btn.textContent;
    btn.textContent = "同步中…";
    C.api("POST", "/api/machines/" + encodeURIComponent(id) + "/sync", {})
      .then(function (res) {
        if (res.data && res.data.ok) C.toast(res.data.missing ? "服务商那边已找不到这台主机" : "状态已同步");
        else C.toast((res.data && res.data.error) || "同步失败");
      })
      .catch(function () { C.toast("同步失败"); })
      .then(function () { load(); });
  }

  function powerMachine(btn) {
    var id = btn.getAttribute("data-id");
    var action = btn.getAttribute("data-mpower");
    var labels = { start: "唤醒", resume: "唤醒", suspend: "暂停", stop: "停止" };
    btn.disabled = true;
    var original = btn.textContent;
    btn.textContent = "处理中…";
    C.api("POST", "/api/machines/" + encodeURIComponent(id) + "/power", { action: action })
      .then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("已发送" + (labels[action] || "操作") + "指令，状态刷新中");
          return load();
        }
        C.toast((res.data && res.data.error) || (labels[action] || "操作") + "失败，主机状态未改变", "error");
      })
      .catch(function () { C.toast((labels[action] || "操作") + "失败：网络异常，主机状态未改变", "error"); })
      .then(function () {
        btn.disabled = false;
        btn.textContent = original;
      });
  }

  function openPortsDialog(id) {
    var ctrl = C.openManageDialog({
      title: "端口转发",
      size: "md",
      bodyHtml: '<div data-ports-body>' + C.emptyState("正在读取", "") + "</div>",
    });
    var bodyEl = ctrl.bodyEl.querySelector("[data-ports-body]");
    function renderPorts(data) {
      var ports = data.ports || [];
      var rows = ports.length
        ? ports
            .map(function (p) {
              return (
                '<div class="port-row"><div class="port-main"><span class="port-name">' +
                C.escapeHtml(p.name || "未命名") +
                ' <span class="subtle">端口 ' +
                p.port +
                "</span></span>" +
                (p.url
                  ? '<a class="port-url" href="' + C.escapeHtml(C.safeHref(p.url)) + '" target="_blank" rel="noopener">' + C.escapeHtml(C.safeHref(p.url)) + "</a>"
                  : "") +
                '</div><button type="button" class="ghost" data-port-del="' +
                p.port +
                '">取消公开</button></div>'
              );
            })
            .join("")
        : C.emptyState("还没有公开的端口", "");
      bodyEl.innerHTML =
        (data.enabled === false ? '<p class="callout danger">这台机器的公网端口功能未开启</p>' : "") +
        rows +
        '<form class="port-add" data-port-form><label>端口<input name="port" type="number" min="1024" max="65535" placeholder="1024 – 65535" /></label>' +
        '<label>名称<input name="name" maxlength="100" placeholder="例如 Web 服务" /></label>' +
        '<button type="submit">公开端口</button></form>' +
        '<p class="subtle">5901 和 6768 是平台保留端口；每台机器最多公开 16 个</p>';
    }
    function refresh() {
      return C.api("GET", "/api/machines/" + encodeURIComponent(id) + "/ports").then(function (res) {
        if (res.data && res.data.ok) renderPorts(res.data);
        else bodyEl.innerHTML = C.emptyState("读取失败", (res.data && res.data.error) || "请稍后再试");
      });
    }
    ctrl.dialog.addEventListener("submit", function (event) {
      var form = event.target.closest("[data-port-form]");
      if (!form) return;
      event.preventDefault();
      var data = new FormData(form);
      C.api("POST", "/api/machines/" + encodeURIComponent(id) + "/ports", {
        port: Number(data.get("port")),
        name: String(data.get("name") || ""),
      }).then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("端口已公开");
          refresh();
        } else C.toast((res.data && res.data.error) || "公开失败", "error");
      });
    });
    ctrl.dialog.addEventListener("click", function (event) {
      var del = event.target.closest("[data-port-del]");
      if (!del) return;
      var port = del.getAttribute("data-port-del");
      C.askConfirm(del, {
        title: "取消公开端口 " + port,
        text: "取消后这个端口不再公开访问",
        confirmLabel: "取消公开端口",
        danger: true,
        onConfirm: function () {
          return C.api("DELETE", "/api/machines/" + encodeURIComponent(id) + "/ports/" + port).then(function (res) {
            if (res.data && res.data.ok) {
              C.toast("已取消公开");
              refresh();
            } else C.toast((res.data && res.data.error) || "取消失败", "error");
          });
        },
      });
    });
    refresh();
  }

  function openKeepaliveDialog(id) {
    C.api("GET", "/api/machines/" + encodeURIComponent(id) + "/keepalive").then(function (res) {
      var policy = (res.data && res.data.keepalive) || { mode: "off", timezone: "Asia/Shanghai", windows: [] };
      var mode = policy.mode || "off";
      var windows = (policy.windows || []).map(function (w) { return { start: w.start, end: w.end }; });
      function windowsHtml() {
        return windows
          .map(function (w, i) {
            return (
              '<div class="keep-window"><input type="time" value="' +
              C.escapeHtml(w.start) +
              '" data-kw-start="' +
              i +
              '" /><span>至</span><input type="time" value="' +
              C.escapeHtml(w.end) +
              '" data-kw-end="' +
              i +
              '" /><button type="button" class="ghost" data-kw-del="' +
              i +
              '">删除</button></div>'
            );
          })
          .join("");
      }
      var ctrl = C.openFormDialog({
        title: "保活设置",
        bodyHtml:
          "<label>保活模式</label>" +
          '<div class="page-tabs" role="tablist">' +
          [
            ["off", "关闭"],
            ["always", "全天"],
            ["windows", "时段"],
          ]
            .map(function (opt) {
              return '<button type="button" class="page-tab" data-kmode="' + opt[0] + '" aria-selected="' + (mode === opt[0] ? "true" : "false") + '">' + opt[1] + "</button>";
            })
            .join("") +
          "</div>" +
          '<div data-kwindows' +
          (mode === "windows" ? "" : " hidden") +
          ">" +
          '<div data-kw-list>' +
          windowsHtml() +
          "</div>" +
          '<button type="button" class="secondary" data-kw-add aria-label="添加时段" title="添加时段"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button>' +
          '<label>时区<input name="timezone" autocomplete="off" value="' +
          C.escapeHtml(policy.timezone || "Asia/Shanghai") +
          '" /></label>' +
          "</div>" +
          (policy.last_result
            ? '<p class="subtle">上次检查：' + C.escapeHtml(policy.last_result) + (policy.last_checked_at ? " · " + C.escapeHtml(C.formatMinute(policy.last_checked_at) || "") : "") + "</p>"
            : "") +
          '<p class="subtle">保活时段内机器被停机或暂停时会自动重新启动</p>',
        submitLabel: "保存",
        onSubmit: function (form) {
          syncWindowInputs();
          var tz = String(new FormData(form).get("timezone") || "Asia/Shanghai");
          return C.api("PUT", "/api/machines/" + encodeURIComponent(id) + "/keepalive", {
            mode: mode,
            timezone: tz,
            windows: mode === "windows" ? windows : [],
          }).then(function (res) {
            if (res.data && res.data.ok) {
              C.toast("保活设置已保存");
              return true;
            }
            throw new Error((res.data && res.data.error) || "保存失败");
          });
        },
      });
      function syncWindowInputs() {
        ctrl.dialog.querySelectorAll("[data-kw-start]").forEach(function (input) {
          var entry = windows[Number(input.getAttribute("data-kw-start"))];
          if (entry) entry.start = input.value;
        });
        ctrl.dialog.querySelectorAll("[data-kw-end]").forEach(function (input) {
          var entry = windows[Number(input.getAttribute("data-kw-end"))];
          if (entry) entry.end = input.value;
        });
      }
      ctrl.dialog.addEventListener("click", function (event) {
        var tab = event.target.closest("[data-kmode]");
        if (tab) {
          mode = tab.getAttribute("data-kmode");
          ctrl.dialog.querySelectorAll("[data-kmode]").forEach(function (b) {
            b.setAttribute("aria-selected", b === tab ? "true" : "false");
          });
          var kw = ctrl.dialog.querySelector("[data-kwindows]");
          if (kw) kw.hidden = mode !== "windows";
          return;
        }
        if (event.target.closest("[data-kw-add]")) {
          if (windows.length >= 5) {
            C.toast("最多 5 个时段", "error");
            return;
          }
          syncWindowInputs();
          windows.push({ start: "09:00", end: "18:00" });
          ctrl.dialog.querySelector("[data-kw-list]").innerHTML = windowsHtml();
          return;
        }
        var del = event.target.closest("[data-kw-del]");
        if (del) {
          syncWindowInputs();
          windows.splice(Number(del.getAttribute("data-kw-del")), 1);
          ctrl.dialog.querySelector("[data-kw-list]").innerHTML = windowsHtml();
        }
      });
    });
  }

  // ---- 接入设备快照：列表 / 创建 / 删除 / 从快照新建机器 ----

  function snapTime(iso) {
    var t = Date.parse(iso || "");
    if (!Number.isFinite(t)) return "";
    var d = new Date(t);
    function pad(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function openSnapshotsDialog(item) {
    var id = item.id;
    var ctrl = C.openManageDialog({
      title: "快照",
      size: "md",
      bodyHtml: "<div data-snap-body>" + C.emptyState("正在读取", "") + "</div>",
    });
    var bodyEl = ctrl.bodyEl.querySelector("[data-snap-body]");
    function sourceName(snap) {
      if (snap.own) return "";
      var found = null;
      state.items.forEach(function (entry) { if (entry.remote_id && entry.remote_id === snap.sourceMachineId) found = entry; });
      return found ? deviceTitle(found) : "其他机器";
    }
    function renderSnaps(snaps) {
      var rows = snaps.length
        ? snaps
            .map(function (snap) {
              var meta = [];
              var when = snapTime(snap.createdAt);
              if (when) meta.push(when);
              if (snap.sizeBytes > 0) meta.push(fmtSize(snap.sizeBytes));
              var src = sourceName(snap);
              if (src) meta.push("来自「" + src + "」");
              var status = snap.status === "pending" ? "保存中" : snap.status === "ready" ? "就绪" : snap.status || "";
              var sid = C.escapeHtml(snap.id);
              return (
                "<div class=\"port-row\"><div class=\"port-main\"><span class=\"port-name\">" +
                C.escapeHtml(snap.name) +
                (status ? " <span class=\"subtle\">" + C.escapeHtml(status) + "</span>" : "") +
                "</span>" +
                (meta.length ? "<span class=\"subtle\">" + C.escapeHtml(meta.join(" · ")) + "</span>" : "") +
                "</div>" +
                "<button type=\"button\" class=\"ghost\" data-snap-spawn=\"" + sid + "\"" + (snap.status && snap.status !== "ready" ? " disabled" : "") + " aria-label=\"新建机器\" title=\"新建机器\">新建</button>" +
                "<button type=\"button\" class=\"ghost\" data-confirm-delete data-delete-label=\"删除快照\" data-delete-effect=\"删除后无法用该快照创建新机器\" data-snap-del=\"" + sid + "\">删除</button></div>"
              );
            })
            .join("")
        : C.emptyState("还没有快照", "给这台机器创建第一个快照");
      bodyEl.innerHTML =
        "<form class=\"port-add\" data-snap-form><label>快照名称<input name=\"name\" maxlength=\"100\" placeholder=\"例如 上线前备份\" /></label>" +
        "<button type=\"submit\" aria-label=\"创建快照\" title=\"创建快照\">创建</button></form>" +
        "<p class=\"subtle\">快照保存这台机器的磁盘（根盘与 /data），不保存正在运行的进程；运行中创建的快照会先显示保存中</p>" +
        rows;
    }
    function refresh() {
      return C.api("GET", "/api/machines/" + encodeURIComponent(id) + "/snapshots").then(function (res) {
        if (res.data && res.data.ok) renderSnaps(res.data.snapshots || []);
        else bodyEl.innerHTML = C.emptyState("读取失败", (res.data && res.data.error) || "请稍后再试");
      });
    }
    ctrl.dialog.addEventListener("submit", function (event) {
      var form = event.target.closest("[data-snap-form]");
      if (!form) return;
      event.preventDefault();
      var data = new FormData(form);
      var name = String(data.get("name") || "").trim();
      if (!name) {
        C.toast("请填写快照名称", "error");
        return;
      }
      C.api("POST", "/api/machines/" + encodeURIComponent(id) + "/snapshots", { name: name }).then(function (res) {
        if (res.data && res.data.ok) {
          C.toast(res.data.snapshot && res.data.snapshot.status === "pending" ? "快照创建中，保存完成后会变为就绪" : "快照已创建");
          refresh();
        } else C.toast((res.data && res.data.error) || "创建失败", "error");
      });
    });
    ctrl.dialog.addEventListener("click", function (event) {
      var del = event.target.closest("[data-snap-del]");
      if (del) {
        var snapId = del.getAttribute("data-snap-del");
        C.api("DELETE", "/api/machines/" + encodeURIComponent(id) + "/snapshots/" + encodeURIComponent(snapId)).then(function (res) {
          if (res.data && res.data.ok) {
            C.toast("快照已删除");
            refresh();
          } else C.toast((res.data && res.data.error) || "删除快照失败，快照仍保留", "error");
        });
        return;
      }
      var spawn = event.target.closest("[data-snap-spawn]");
      if (spawn && !spawn.disabled) {
        var spawnId = spawn.getAttribute("data-snap-spawn");
        C.askConfirm({
          anchor: ctrl.confirmSlot,
          title: "用快照新建机器",
          text: "会占用一个机器名额，新机器会出现在云主机列表里",
          confirmLabel: "新建机器",
        }).then(function (yes) {
          if (!yes) return;
          spawn.disabled = true;
          C.api("POST", "/api/machines/" + encodeURIComponent(id) + "/snapshots/" + encodeURIComponent(spawnId) + "/spawn", {})
            .then(function (res) {
              if (res.data && res.data.ok) {
                C.toast("已新建机器「" + (res.data.name || "") + "」，列表已同步");
                ctrl.close();
                load();
              } else {
                spawn.disabled = false;
                C.toast((res.data && res.data.error) || "新建失败", "error");
              }
            })
            .catch(function () {
              spawn.disabled = false;
              C.toast("新建失败", "error");
            });
        });
      }
    });
    refresh();
  }

  // 服务商管理：点卡片选中连接，在同一面板里改名、换凭据、接入设备
  var connPanelCtrl = null;
  var connPanelState = null;

  function freshConnPanelState() {
    return {
      selectedId: "",
      devices: null,
      devicesError: "",
      devicesLoading: false,
      devicesStale: false,
      importing: false,
      importGroupId: "",
      notice: null,
      testNotice: null,
    };
  }

  function setConnTestStatus(text, isError) {
    if (connPanelState) connPanelState.testNotice = text ? { text: text, error: !!isError } : null;
    var el = connPanelCtrl && connPanelCtrl.bodyEl.querySelector("[data-conn-test-status]");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-error", !!isError);
  }

  function connTestStatusHtml() {
    var notice = connPanelState && connPanelState.testNotice;
    return (
      '<p class="manage-status' + (notice && notice.error ? " is-error" : "") +
      '" data-conn-test-status role="status">' +
      (notice ? C.escapeHtml(notice.text) : "") +
      "</p>"
    );
  }

  function findConn(id) {
    var found = null;
    state.connections.forEach(function (entry) { if (entry.id === id) found = entry; });
    return found;
  }

  function copyValueHtml(value) {
    var shown = C.escapeHtml(value);
    return "<span class=\"copy-text\" tabindex=\"0\" role=\"button\" data-copy=\"" + shown + "\" data-label=\"" + shown + "\" title=\"点击复制\">" + shown + "</span>";
  }

  function connCredInner(conn, kick) {
    var entry = connCreds[conn.id];
    if (entry && entry.status === "ok") return entry.value ? copyValueHtml(entry.value) : "已保存";
    if (entry && entry.status === "error") {
      return "<span class=\"copy-text\" data-conn-cred-retry=\"" + C.escapeHtml(conn.id) + "\" title=\"读取失败，点击重试\">读取失败，重试</span>";
    }
    if (kick) ensureConnCred(conn.id);
    return "读取中";
  }

  function connCredHtml(conn) {
    return "<span data-conn-cred=\"" + C.escapeHtml(conn.id) + "\">" + connCredInner(conn, true) + "</span>";
  }

  function paintConnCred(id) {
    var conn = findConn(id);
    if (!conn) return;
    var html = connCredInner(conn, false);
    document.querySelectorAll("[data-conn-cred]").forEach(function (node) {
      if (node.getAttribute("data-conn-cred") === id) node.innerHTML = html;
    });
  }

  // 凭据配置取回后预填进编辑表单：只填还空着的字段，用户已输入的不覆盖。
  function fillConnCredForm(id) {
    if (!connPanelCtrl || !connPanelState || connPanelState.selectedId !== id) return;
    var entry = connCreds[id];
    if (!entry || entry.status !== "ok" || !entry.config) return;
    var form = connPanelCtrl.bodyEl.querySelector("form[data-conn-cred]");
    if (!form) return;
    form.querySelectorAll("[data-wiz-field]").forEach(function (el) {
      var key = el.getAttribute("data-wiz-field");
      if (key && typeof entry.config[key] === "string" && el.value === "") el.value = entry.config[key];
    });
  }

  function ensureConnCred(id) {
    var entry = connCreds[id];
    if (entry && (entry.status === "loading" || entry.status === "ok")) return;
    var ticket = {};
    connCreds[id] = { status: "loading", value: "", ticket: ticket };
    C.api("GET", "/api/machines/providers/" + encodeURIComponent(id) + "/credential")
      .then(function (res) {
        if (!connCreds[id] || connCreds[id].ticket !== ticket) return;
        if (res.data && res.data.ok && typeof res.data.credential === "string") {
          connCreds[id] = {
            status: "ok",
            value: res.data.credential,
            config: res.data.config && typeof res.data.config === "object" ? res.data.config : null,
          };
        } else {
          connCreds[id] = { status: "error", value: "" };
        }
        paintConnCred(id);
        fillConnCredForm(id);
      })
      .catch(function () {
        if (!connCreds[id] || connCreds[id].ticket !== ticket) return;
        connCreds[id] = { status: "error", value: "" };
        paintConnCred(id);
      });
  }

  function retryConnCred(id) {
    if (!id) return;
    delete connCreds[id];
    ensureConnCred(id);
    paintConnCred(id);
  }

  function findMachine(id) {
    var found = null;
    state.items.forEach(function (entry) { if (entry.id === id) found = entry; });
    return found;
  }

  function workerTokenInner(item, kick) {
    var entry = workerTokens[item.id];
    if (entry && entry.status === "ok") return entry.value ? copyValueHtml(entry.value) : "未填写";
    if (entry && entry.status === "error") {
      return "<span class=\"copy-text\" data-worker-token-retry=\"" + C.escapeHtml(item.id) + "\" title=\"读取失败，点击重试\">读取失败，重试</span>";
    }
    if (entry && entry.status === "loading") return "读取中";
    if (kick) {
      ensureWorkerToken(item.id);
      return "读取中";
    }
    return item.has_api_token ? "读取中" : "未填写";
  }

  function workerTokenHtml(item, kick) {
    if (!item.has_api_token && !(workerTokens[item.id] && workerTokens[item.id].status === "ok" && workerTokens[item.id].value)) {
      return "未填写";
    }
    if (!kick && !workerTokens[item.id]) return "读取中";
    return "<span data-worker-token=\"" + C.escapeHtml(item.id) + "\">" + workerTokenInner(item, !!kick) + "</span>";
  }

  function paintWorkerToken(id) {
    var item = findMachine(id);
    if (!item) return;
    var html = workerTokenInner(item, false);
    document.querySelectorAll("[data-worker-token]").forEach(function (node) {
      if (node.getAttribute("data-worker-token") === id) node.innerHTML = html;
    });
  }

  function ensureWorkerToken(id) {
    var entry = workerTokens[id];
    if (entry && (entry.status === "loading" || entry.status === "ok")) return;
    var ticket = {};
    workerTokens[id] = { status: "loading", value: "", ticket: ticket };
    C.api("POST", "/api/machines/" + encodeURIComponent(id) + "/reveal")
      .then(function (res) {
        if (!workerTokens[id] || workerTokens[id].ticket !== ticket) return;
        if (res.data && res.data.ok && res.data.reveal && typeof res.data.reveal.secret === "string") {
          workerTokens[id] = { status: "ok", value: res.data.reveal.secret };
        } else {
          workerTokens[id] = { status: "error", value: "" };
        }
        paintWorkerToken(id);
      })
      .catch(function () {
        if (!workerTokens[id] || workerTokens[id].ticket !== ticket) return;
        workerTokens[id] = { status: "error", value: "" };
        paintWorkerToken(id);
      });
  }

  function retryWorkerToken(id) {
    if (!id) return;
    delete workerTokens[id];
    ensureWorkerToken(id);
    paintWorkerToken(id);
  }

  function setConnStatus(text, isError) {
    var el = connPanelCtrl && connPanelCtrl.bodyEl.querySelector("[data-conn-status]");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-error", !!isError);
  }

  function rememberImportGroup() {
    if (!connPanelCtrl || !connPanelState) return;
    var el = connPanelCtrl.bodyEl.querySelector('[name="import_group_id"]');
    if (el) connPanelState.importGroupId = el.value;
  }

  function testSummary(conn) {
    if (!conn.last_test_at) return "尚未测试";
    var when = C.formatMinute(conn.last_test_at) || "";
    var result = conn.last_test_ok ? "成功" : "失败";
    return when ? result + " · " + when : result;
  }

  function deviceStateText(device) {
    if (device.state && REMOTE_STATE_LABELS[device.state]) return REMOTE_STATE_LABELS[device.state];
    return device.status === "running" ? "运行中" : "已停止";
  }

  function credentialFields(provider) {
    if (provider === "huawei") {
      return (
        "<label>Access Key<input data-wiz-field=\"accessKey\" data-secret-input maxlength=\"200\" autocomplete=\"off\" /></label>" +
        "<label>Secret Key<input data-wiz-field=\"secretKey\" type=\"text\" data-secret-input maxlength=\"500\" autocomplete=\"off\" /></label>" +
        "<label>区域<input data-wiz-field=\"region\" maxlength=\"60\" autocomplete=\"off\" /></label>" +
        "<label>Project ID<input data-wiz-field=\"projectId\" maxlength=\"200\" autocomplete=\"off\" /></label>" +
        "<label>接口地址（选填）<input data-wiz-field=\"endpoint\" maxlength=\"300\" autocomplete=\"off\" /></label>"
      );
    }
    if (provider === "mcp") {
      return (
        "<label>MCP 端点<input data-wiz-field=\"endpoint\" maxlength=\"500\" autocomplete=\"off\" /></label>" +
        "<label>令牌（选填）<input data-wiz-field=\"token\" type=\"text\" data-secret-input maxlength=\"2000\" autocomplete=\"off\" /></label>" +
        "<label>设备列表工具名<input data-wiz-field=\"toolName\" maxlength=\"200\" autocomplete=\"off\" /></label>"
      );
    }
    return wizardConfigFields(provider);
  }

  function connProviderIconId(conn) {
    var provider = (conn && conn.provider) || "";
    var label = (conn && (conn.provider_label || providerLabel(provider))) || "";
    var symbol = HMIcons.match(provider) || HMIcons.match(label);
    if (symbol) return symbol;
    if (provider === "mcp") return "icon-gateway";
    return "icon-cloud";
  }

  function connDeviceCount(conn) {
    if (typeof conn.device_count === "number") return conn.device_count;
    return state.items.filter(function (it) { return it.connection_id === conn.id; }).length;
  }

  function connCardsHtml() {
    if (!state.connections.length) {
      return (
        '<div class="conn-empty">' +
        C.emptyState("还没有服务商连接", "") +
        '<button type="button" class="add-button" data-conn-add aria-label="添加云主机" title="添加云主机"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button>' +
        "</div>"
      );
    }
    var cards = state.connections
      .map(function (conn) {
        var selected = connPanelState && connPanelState.selectedId === conn.id;
        return C.record({
          id: conn.id,
          className: "conn-card" + (selected ? " is-selected" : ""),
          iconHtml: HMIcons.svg(connProviderIconId(conn), "icon record-icon"),
          title: conn.name,
          pill: conn.provider_label || providerLabel(conn.provider),
          corner: selected ? C.badge("已选", "accent") : '<span class="conn-pick-hint">查看</span>',
          facts: [
            ["已接入设备", connDeviceCount(conn) + " 台"],
          ],
          manage: "provider:" + conn.id,
        });
      })
      .join("");
    return C.cardList(cards);
  }

  function connInfoHtml(conn) {
    var rows = [
      ["服务商", C.escapeHtml(conn.provider_label || providerLabel(conn.provider))],
      ["最近测试", C.escapeHtml(testSummary(conn))],
      ["创建时间", C.escapeHtml(C.formatMinute(conn.created_at) || "—")],
    ];
    if (conn.last_test_at && !conn.last_test_ok && conn.last_error) rows.push(["失败原因", C.escapeHtml(conn.last_error)]);
    return (
      '<dl class="kv">' +
      rows
        .map(function (pair) {
          return "<div><dt>" + C.escapeHtml(pair[0]) + "</dt><dd>" + pair[1] + "</dd></div>";
        })
        .join("") +
      "</dl>"
    );
  }

  function deviceStatusKind(device) {
    var st = device.state || (device.status === "running" ? "running" : "stopped");
    if (st === "running") return "ok";
    if (st === "error") return "danger";
    if (st === "stopped" || st === "deleted") return "idle";
    return "warn";
  }

  function connDevicesHtml() {
    if (!connPanelState) return "";
    var devices = connPanelState.devices || [];
    var known = !!connPanelState.devices;
    var pending = devices.filter(function (device) { return !device.imported; }).length;
    var head =
      '<div class="conn-section-head"><h3 class="conn-section-title">接入设备</h3>' +
      (known ? '<span class="conn-count">' + devices.length + " 台</span>" : "") +
      "</div>";
    if (connPanelState.devicesLoading && !known) return head + C.emptyState("正在读取设备", "");
    if (connPanelState.devicesError && !devices.length) {
      return (
        head +
        '<p class="callout danger" role="alert">' +
        C.escapeHtml(connPanelState.devicesError) +
        "</p>" +
        '<div class="manage-actions"><button type="button" class="secondary" data-conn-retry>重试</button></div>'
      );
    }
    if (!devices.length) return head + C.emptyState("服务商那边没有设备", "");
    var rows = devices
      .map(function (device) {
        var id = C.escapeHtml(device.remoteId);
        var name = C.escapeHtml(device.name || device.remoteId);
        var meta = C.escapeHtml([deviceStateText(device), device.spec].filter(Boolean).join(" · "));
        var dot = '<span class="ui-status-dot" data-status="' + deviceStatusKind(device) + '" aria-hidden="true"></span>';
        var main =
          dot +
          '<span class="wiz-device-main"><span class="wiz-device-name">' +
          name +
          "</span>" +
          (meta ? '<span class="wiz-device-meta">' + meta + "</span>" : "") +
          "</span>";
        if (device.imported) {
          return '<div class="conn-device is-imported"><div class="wiz-device">' + main + C.badge("已接入", "accent") + "</div></div>";
        }
        return (
          '<div class="conn-device"><label class="wiz-device"><input type="checkbox" data-conn-device="' +
          id +
          '" />' +
          main +
          C.badge("未接入") +
          '</label><button type="button" class="secondary" data-conn-import-one="' +
          id +
          '">接入</button></div>'
        );
      })
      .join("");
    var bar = pending
      ? '<div class="conn-import-bar"><label>接入到分组' +
        C.groupSelect("import_group_id", state.groups, connPanelState.importGroupId || "") +
        '</label><button type="button" class="secondary" data-conn-import disabled>接入选中</button></div>'
      : "";
    return (
      head +
      (connPanelState.devicesLoading ? '<p class="subtle">正在刷新设备列表</p>' : "") +
      '<div class="conn-devices">' +
      rows +
      "</div>" +
      bar
    );
  }

  function connDetailHtml(conn) {
    var cid = C.escapeHtml(conn.id);
    return (
      '<div class="conn-detail">' +
      C.credentialNotice() +
      C.manageInfoHead({
        iconHtml: HMIcons.svg(connProviderIconId(conn), "icon"),
        title: conn.name,
        sub: conn.provider_label || providerLabel(conn.provider),
      }) +
      '<section class="conn-section">' +
      '<h3 class="conn-section-title">连接信息</h3>' +
      connInfoHtml(conn) +
      '<form data-conn-rename novalidate>' +
      '<label>连接名称<input name="name" maxlength="60" autocomplete="off" value="' +
      C.escapeHtml(conn.name) +
      '" /></label>' +
      '<div class="manage-actions"><button type="submit" class="secondary">保存名称</button></div>' +
      "</form>" +
      "</section>" +
      '<section class="conn-section">' +
      '<h3 class="conn-section-title">凭据</h3>' +
      '<div class="conn-cred-line"><span class="conn-field-label">当前凭据</span>' +
      connCredHtml(conn) +
      "</div>" +
      connTestStatusHtml() +
      '<form data-conn-cred novalidate>' +
      credentialFields(conn.provider) +
      '<p class="subtle">保存前会先测试，通过后才替换现有凭据</p>' +
      '<div class="manage-actions">' +
      '<button type="button" class="secondary" data-conn="test" data-id="' +
      cid +
      '">测试连接</button>' +
      '<button type="submit">保存凭据</button>' +
      "</div>" +
      "</form>" +
      "</section>" +
      '<section class="conn-section" data-conn-devices>' +
      connDevicesHtml() +
      "</section>" +
      '<div class="manage-actions conn-danger-row">' +
      '<button type="button" class="secondary" data-conn="sync" data-id="' +
      cid +
      '">同步</button>' +
      '<button type="button" class="danger" data-conn="delete" data-id="' +
      cid +
      '">删除连接</button>' +
      "</div></div>"
    );
  }

  function noticeHtml() {
    var notice = connPanelState && connPanelState.notice;
    if (connPanelState) connPanelState.notice = null;
    if (!notice) return '<p class="manage-status" data-conn-status role="status"></p>';
    return '<p class="manage-status' + (notice.error ? " is-error" : "") + '" data-conn-status role="status">' + C.escapeHtml(notice.text) + "</p>";
  }

  function connPanelHtml() {
    var selected = connPanelState && connPanelState.selectedId ? findConn(connPanelState.selectedId) : null;
    if (connPanelState && connPanelState.selectedId && !selected) connPanelState.selectedId = "";
    return (
      noticeHtml() +
      '<div class="conn-admin' +
      (selected ? " has-detail" : "") +
      '"><div class="conn-list">' +
      connCardsHtml() +
      "</div>" +
      (selected ? connDetailHtml(selected) : "") +
      "</div>"
    );
  }

  function syncImportButton() {
    if (!connPanelCtrl) return;
    var btn = connPanelCtrl.bodyEl.querySelector("[data-conn-import]");
    if (!btn) return;
    var n = connPanelCtrl.bodyEl.querySelectorAll("[data-conn-device]:checked").length;
    btn.disabled = !n || !!(connPanelState && connPanelState.importing);
    btn.textContent = n ? "接入选中（" + n + "）" : "接入选中";
  }

  function paintConnDevices() {
    if (!connPanelCtrl) return;
    rememberImportGroup();
    var slot = connPanelCtrl.bodyEl.querySelector("[data-conn-devices]");
    if (!slot) return;
    slot.innerHTML = connDevicesHtml();
    syncImportButton();
  }

  function paintConnPanel() {
    if (!connPanelCtrl || !connPanelState) return;
    rememberImportGroup();
    var slot = connPanelCtrl.bodyEl.querySelector("[data-conn-panel]");
    if (!slot) return;
    slot.innerHTML = connPanelHtml();
    syncImportButton();
    if (connPanelState.selectedId) fillConnCredForm(connPanelState.selectedId);
  }

  function fetchConnDevices(id) {
    if (!connPanelState) return;
    connPanelState.devicesLoading = true;
    connPanelState.devicesError = "";
    paintConnDevices();
    C.api("GET", "/api/machines/providers/" + encodeURIComponent(id) + "/devices")
      .then(function (res) {
        if (!connPanelState || connPanelState.selectedId !== id) return;
        connPanelState.devicesLoading = false;
        if (!res.data || !res.data.ok) {
          connPanelState.devices = null;
          connPanelState.devicesError = (res.data && res.data.error) || "设备列表读取失败";
        } else {
          connPanelState.devices = res.data.devices || [];
          connPanelState.devicesError = "";
        }
        paintConnDevices();
      })
      .catch(function () {
        if (!connPanelState || connPanelState.selectedId !== id) return;
        connPanelState.devicesLoading = false;
        connPanelState.devices = null;
        connPanelState.devicesError = "网络异常，请重试";
        paintConnDevices();
      });
  }

  function selectConnection(id) {
    if (!connPanelState || !findConn(id)) return;
    if (connPanelState.selectedId === id) {
      fetchConnDevices(id);
      return;
    }
    connPanelState.selectedId = id;
    connPanelState.devices = null;
    connPanelState.devicesError = "";
    connPanelState.devicesLoading = true;
    connPanelState.notice = null;
    connPanelState.testNotice = null;
    paintConnPanel();
    fetchConnDevices(id);
  }

  function afterConnWrite(text, isError) {
    if (connPanelState) {
      connPanelState.notice = text ? { text: text, error: !!isError } : null;
      connPanelState.devicesStale = true;
    }
    return load();
  }

  function importDevices(ids, btn) {
    if (!connPanelState || !connPanelState.selectedId) return;
    var clean = (ids || []).filter(Boolean);
    if (!clean.length) {
      setConnStatus("请先勾选要接入的设备", true);
      return;
    }
    if (connPanelState.importing) return;
    connPanelState.importing = true;
    if (btn) btn.disabled = true;
    rememberImportGroup();
    var groupId = connPanelState.importGroupId || null;
    C.api("POST", "/api/machines/providers/" + encodeURIComponent(connPanelState.selectedId) + "/import", {
      deviceIds: clean,
      groupId: groupId,
    })
      .then(function (res) {
        if (connPanelState) connPanelState.importing = false;
        if (!res.data || !res.data.ok) {
          if (btn && btn.isConnected) btn.disabled = false;
          setConnStatus((res.data && res.data.error) || "接入失败", true);
          syncImportButton();
          return;
        }
        var n = res.data.imported || 0;
        var skipped = res.data.skipped || 0;
        var text = n ? "已接入 " + n + " 台" : "所选设备都已接入";
        if (n && skipped) text += "，跳过 " + skipped + " 台已接入的";
        afterConnWrite(text, false);
      })
      .catch(function () {
        if (connPanelState) connPanelState.importing = false;
        if (btn && btn.isConnected) btn.disabled = false;
        setConnStatus("网络异常，请重试", true);
        syncImportButton();
      });
  }

  function submitConnRename(form) {
    if (!connPanelState || !connPanelState.selectedId) return;
    var input = form.querySelector('[name="name"]');
    var name = input ? input.value.trim() : "";
    if (!name) {
      setConnStatus("请填写连接名称", true);
      return;
    }
    if (Array.from(name).length > 60) {
      setConnStatus("名称最多 60 个字", true);
      return;
    }
    var btn = form.querySelector('[type="submit"]');
    if (btn) btn.disabled = true;
    C.api("PATCH", "/api/machines/providers/" + encodeURIComponent(connPanelState.selectedId), { name: name })
      .then(function (res) {
        if (!res.data || !res.data.ok) {
          if (btn) btn.disabled = false;
          setConnStatus((res.data && res.data.error) || "保存失败，请重试", true);
          return;
        }
        afterConnWrite("名称已保存", false);
      })
      .catch(function () {
        if (btn) btn.disabled = false;
        setConnStatus("网络异常，请重试", true);
      });
  }

  function readConnConfig(form) {
    var config = {};
    form.querySelectorAll("[data-wiz-field]").forEach(function (el) {
      config[el.getAttribute("data-wiz-field")] = el.value.trim();
    });
    return config;
  }

  function submitConnCredentials(form) {
    if (!connPanelState || !connPanelState.selectedId) return;
    var btn = form.querySelector('[type="submit"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = "正在验证…";
    }
    setConnTestStatus("正在验证…", false);
    C.api("POST", "/api/machines/providers/" + encodeURIComponent(connPanelState.selectedId) + "/credentials", { config: readConnConfig(form) })
      .then(function (res) {
        if (!res.data || !res.data.ok) {
          if (btn) {
            btn.disabled = false;
            btn.textContent = "保存凭据";
          }
          setConnTestStatus((res.data && res.data.error) || "凭据未更新", true);
          return;
        }
        if (connPanelState && connPanelState.selectedId) delete connCreds[connPanelState.selectedId];
        setConnTestStatus("测试通过，凭据已更新", false);
        afterConnWrite("", false);
      })
      .catch(function () {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "保存凭据";
        }
        setConnTestStatus("网络异常，请重试", true);
      });
  }

  function handleConnSubmit(event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.hasAttribute("data-conn-rename")) {
      event.preventDefault();
      submitConnRename(form);
      return;
    }
    if (form.hasAttribute("data-conn-cred")) {
      event.preventDefault();
      submitConnCredentials(form);
    }
  }

  function handleConnChange(event) {
    var target = event.target;
    if (target instanceof Element && target.matches("[data-conn-device]")) syncImportButton();
  }

  function openProvidersPanel() {
    connPanelState = freshConnPanelState();
    if (state.connections.length) {
      connPanelState.selectedId = state.connections[0].id;
      connPanelState.devicesLoading = true;
    }
    connPanelCtrl = C.openManageDialog({
      title: "服务商管理",
      size: "lg",
      bodyHtml: '<div data-conn-panel></div>',
    });
    paintConnPanel();
    if (connPanelState.selectedId) fetchConnDevices(connPanelState.selectedId);
    connPanelCtrl.dialog.addEventListener("click", handleClick);
    connPanelCtrl.dialog.addEventListener("submit", handleConnSubmit);
    connPanelCtrl.dialog.addEventListener("change", handleConnChange);
  }

  function refreshConnPanel() {
    if (!connPanelCtrl || !connPanelCtrl.dialog.open || !connPanelState) return;
    if (connPanelState.selectedId && !findConn(connPanelState.selectedId)) {
      connPanelState.selectedId = "";
      connPanelState.devices = null;
      connPanelState.devicesError = "";
      connPanelState.devicesLoading = false;
      connPanelState.devicesStale = false;
      connPanelState.testNotice = null;
    }
    var refetch = !!(connPanelState.selectedId && connPanelState.devicesStale);
    if (refetch) {
      connPanelState.devicesStale = false;
      connPanelState.devicesLoading = true;
    }
    paintConnPanel();
    if (refetch) fetchConnDevices(connPanelState.selectedId);
  }

  function openCloudWizard() {
    var wiz = { provider: "instabox", tested: false, devices: [] };
    var ctrl = C.openFormDialog({
      title: "添加云主机",
      wide: true,
      actionsLeftHtml: "<button type=\"button\" class=\"secondary\" data-wiz-test>测试连接</button>",
      bodyHtml:
        "<div class=\"auth-type\"><span>服务商</span>" +
        "<div class=\"page-tabs auth-tabs\" role=\"tablist\" aria-label=\"服务商\">" +
        "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-wiz-provider=\"instabox\" aria-selected=\"true\">InstaBox</button>" +
        "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-wiz-provider=\"future\" aria-selected=\"false\" disabled>更多厂商（即将支持）</button>" +
        "</div></div>" +
        "<div data-wiz-config>" + wizardConfigFields("huawei") + "</div>" +
        "<label>连接名称（可留空）<input name=\"conn_name\" maxlength=\"60\" autocomplete=\"off\" placeholder=\"留空按服务商自动命名\" /></label>" +
        "<label>导入到分组" + C.groupSelect("group_id", state.groups, "") + "</label>" +
        "<p class=\"subtle\" data-wiz-status>尚未测试</p>" +
        "<div class=\"wiz-devices\" data-wiz-devices></div>",
      submitLabel: "接入设备",
      onSubmit: function (c) {
        if (!wiz.tested) { c.setError("请先点「测试连接」，拉到设备列表后才能接入"); return; }
        var ids = [];
        c.form.querySelectorAll("[data-wiz-device]:checked").forEach(function (box) { ids.push(box.getAttribute("data-wiz-device")); });
        if (!ids.length) { c.setError("请至少勾选一台要接入的设备"); return; }
        c.setBusy(true);
        C.api("POST", "/api/machines/providers", {
          provider: wiz.provider,
          name: C.val(c, "conn_name"),
          config: wiz.config || {},
          device_ids: ids,
          group_id: C.val(c, "group_id") || null,
        })
          .then(function (res) {
            c.setBusy(false);
            if (!res.data || !res.data.ok) { c.setError((res.data && res.data.error) || "保存失败，请重试"); return; }
            c.close();
            load();
          })
          .catch(function () { c.setBusy(false); c.setError("网络异常，请重试"); });
      },
    });
    var form = ctrl.form;
    var configBox = form.querySelector("[data-wiz-config]");
    var statusEl = form.querySelector("[data-wiz-status]");
    var devicesBox = form.querySelector("[data-wiz-devices]");
    function invalidate(message) {
      wiz.tested = false;
      wiz.devices = [];
      devicesBox.innerHTML = "";
      statusEl.textContent = message || "尚未测试";
    }
    function readConfig() {
      var config = {};
      form.querySelectorAll("[data-wiz-field]").forEach(function (el) {
        config[el.getAttribute("data-wiz-field")] = el.value.trim();
      });
      return config;
    }
    form.addEventListener("click", function (event) {
      var tab = event.target.closest("[data-wiz-provider]");
      if (!tab || tab.disabled) return;
      form.querySelectorAll("[data-wiz-provider]").forEach(function (b) {
        b.setAttribute("aria-selected", b === tab ? "true" : "false");
      });
      wiz.provider = tab.getAttribute("data-wiz-provider");
      configBox.innerHTML = wizardConfigFields(wiz.provider);
      invalidate("尚未测试");
    });
    form.addEventListener("input", function (event) {
      var t = event.target;
      if (t && t.hasAttribute("data-wiz-field") && wiz.tested) invalidate("配置已变更，请重新测试");
    });
    form.addEventListener("click", function (event) {
      var btn = event.target.closest("[data-wiz-test]");
      if (!btn) return;
      var config = readConfig();
      btn.disabled = true;
      statusEl.textContent = "正在测试…";
      devicesBox.innerHTML = "";
      C.api("POST", "/api/machines/providers/test", { provider: wiz.provider, config: config })
        .then(function (res) {
          btn.disabled = false;
          if (!res.data || !res.data.ok) {
            wiz.tested = false;
            statusEl.textContent = "测试失败：" + ((res.data && res.data.error) || "请稍后重试");
            return;
          }
          wiz.tested = true;
          wiz.config = config;
          wiz.devices = res.data.devices || [];
          statusEl.textContent = "测试成功，共 " + wiz.devices.length + " 台设备可接入";
          devicesBox.innerHTML = wiz.devices.map(function (device) {
            var meta = [device.status === "running" ? "运行中" : "已停止", device.os, device.spec, device.ip].filter(Boolean).join(" · ");
            return "<label class=\"wiz-device\"><input type=\"checkbox\" data-wiz-device=\"" + C.escapeHtml(device.remoteId) + "\" /><span class=\"wiz-device-main\"><span class=\"wiz-device-name\">" + C.escapeHtml(device.name || device.remoteId) + "</span>" + (meta ? "<span class=\"wiz-device-meta\">" + C.escapeHtml(meta) + "</span>" : "") + "</span></label>";
          }).join("");
        })
        .catch(function () {
          btn.disabled = false;
          wiz.tested = false;
          statusEl.textContent = "测试失败：网络异常，请重试";
        });
    });
  }

  // 查看 SSH 密码：走 reveal 接口拿明文（服务端记审计），与保险库同口径
  // 复制配置：经审计的 reveal 接口取回用户名与密码/密钥，拼成逐项
  // 写全称的纯文本整份复制；取不到机密就整份不复制。
  function copyServerConfig(item, btn) {
    btn.disabled = true;
    C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/reveal")
      .then(function (result) {
        if (!result.data || !result.data.ok || !result.data.reveal || !result.data.reveal.secret) {
          C.toast("还没有保存密码或密钥，未复制");
          return;
        }
        var reveal = result.data.reveal;
        var lines = [];
        lines.push(item.note ? "服务器备注名：" + item.note : "服务器名称：" + deviceTitle(item));
        lines.push("服务器 IP 地址：" + (item.ip || item.ssh_host || "未填写"));
        lines.push("连接端口：" + (item.ssh_port || 22));
        lines.push("登录用户名：" + (reveal.ssh_user || "未填写"));
        if (item.auth_type === "key") lines.push("登录密钥：\n" + reveal.secret);
        else lines.push("登录密码：" + reveal.secret);
        return C.copyText(lines.join("\n")).then(function () { C.toast("连接配置已复制"); });
      })
      .catch(function () { C.toast("复制失败，请稍后重试"); })
      .then(function () { btn.disabled = false; });
  }

  function openRevealDialog(item) {
    var ctrl = C.openFormDialog({
      title: "查看 SSH 密码",
      bodyHtml: C.emptyState("正在读取", ""),
      submitLabel: "关闭",
      onSubmit: function (c) { c.close(); },
    });
    C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/reveal")
      .then(function (result) {
        if (!result.data || !result.data.ok) {
          ctrl.setBody(C.emptyState("读取失败", (result.data && result.data.error) || "请稍后重试"));
          return;
        }
        var value = result.data.reveal.secret;
        var secretHtml = value
          ? C.copyLine(value, "复制密码")
          : "<p class=\"subtle\">还没有保存 SSH 密码或私钥</p>";
        var facts = [
          ["主机", C.escapeHtml((item.ssh_host || item.ip || "未填写") + (item.ssh_port ? ":" + item.ssh_port : ""))],
          ["用户名", C.escapeHtml(result.data.reveal.ssh_user || "未填写")],
          ["密码", C.escapeHtml(value || "无")],
          ["更新时间", C.escapeHtml(C.formatMinute(item.updated_at) || "—")],
        ];
        ctrl.setBody((value ? C.credentialNotice() : "") + secretHtml + C.record({ id: item.id, title: item.name, facts: facts }));
      })
      .catch(function () {
        ctrl.setBody(C.emptyState("读取失败", "网络异常，请重试"));
      });
  }

  // 查看 Workers：服务端用存好的令牌实时拉取，失败把 Cloudflare 的错误原样展示
  // ---- Workers 账号面板：账号信息 + 资产页签（域名 / Workers / D1 / R2 / KV） ----
  var workerStatsCache = {};
  function fmtSize(bytes) {
    var b = Number(bytes) || 0;
    if (b >= 1024 * 1024) return (b / 1048576).toFixed(1).replace(/\.0$/, "") + " MB";
    return (b > 0 ? Math.max(1, Math.round(b / 1024)) : 0) + " KB";
  }
  // Relative time for deployment rows and the card's 最近部署 fact.
  function relTime(value) {
    var time = typeof value === "number" ? value : value ? new Date(value).getTime() : NaN;
    if (!Number.isFinite(time) || time <= 0) return "";
    var diff = Date.now() - time;
    if (diff < 0) return C.formatMinute(time) || "";
    if (diff < 60 * 1000) return "刚刚";
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + " 分钟前";
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + " 小时前";
    if (diff < 30 * 24 * 60 * 60 * 1000) return Math.floor(diff / 86400000) + " 天前";
    return C.formatMinute(time) || "";
  }
  // Vercel deployment states, shown as the API returns them; the tone only
  // colours the status dot.
  var VERCEL_STATE_TONE = {
    READY: "ok", BUILDING: "warn", QUEUED: "warn", INITIALIZING: "warn",
    ERROR: "bad", CANCELED: "idle",
  };
  function vercelStateTone(state) {
    return VERCEL_STATE_TONE[String(state || "").toUpperCase()] || "idle";
  }
  function vercelStateHtml(state) {
    var text = String(state || "").trim().toUpperCase();
    if (!text) return "—";
    return "<span class=\"status-indicator\" data-status=\"" + vercelStateTone(text) + "\">" + C.escapeHtml(text) + "</span>";
  }
  function urlHost(url) {
    return String(url || "").replace(/^https?:\/\//i, "");
  }
  function copyUrlHtml(url) {
    var full = String(url || "").trim();
    if (!full) return "—";
    var shown = urlHost(full);
    return "<span class=\"copy-text\" tabindex=\"0\" role=\"button\" data-copy=\"" + C.escapeHtml(full) + "\" data-label=\"" + C.escapeHtml(shown) + "\" title=\"点击复制\">" + C.escapeHtml(shown) + "</span>";
  }
  function vercelAccountText(stats, key) {
    if (!stats || !stats.account) return "—";
    var value = stats.account[key];
    return typeof value === "string" && value.trim() ? value : "—";
  }
  function workerStatSpan(item, metric) {
    return "<span data-wstat=\"" + C.escapeHtml(item.id) + ":" + metric + "\">…</span>";
  }
  function workerStatText(stats, metric) {
    if (!stats) return "—";
    if (metric === "workers") return stats.workers_total == null ? "—" : stats.workers_total + " 个";
    if (metric === "requests") return stats.requests_24h == null ? "—" : "近 24 小时 " + stats.requests_24h + " 次";
    if (metric === "d1") return stats.d1_count == null ? "—" : stats.d1_count + " 个 · " + fmtSize(stats.d1_bytes);
    if (metric === "zones") return stats.zones_total == null ? "—" : stats.zones_total + " 个";
    if (metric === "projects") return stats.projects_total == null ? "—" : stats.projects_total + " 个";
    if (metric === "vdomains") return stats.domains_total == null ? "—" : stats.domains_total + " 个";
    if (metric === "deploy") {
      var deploy = stats.latest_deploy;
      if (!deploy) return "—";
      var pieces = [];
      var state = String(deploy.state || "").trim().toUpperCase();
      var when = relTime(deploy.created_at);
      if (state) pieces.push(state);
      if (when) pieces.push(when);
      return pieces.length ? pieces.join(" · ") : "—";
    }
    if (metric === "vuser") return vercelAccountText(stats, "username");
    if (metric === "vemail") return vercelAccountText(stats, "email");
    if (metric === "vname") return vercelAccountText(stats, "name");
    if (metric === "vteam") return vercelAccountText(stats, "team_name");
    if (metric === "vplan") return vercelAccountText(stats, "team_plan");
    return "—";
  }
  function paintWorkerStats(id) {
    var cached = workerStatsCache[id];
    if (cached === undefined || cached === "loading") return;
    document.querySelectorAll("[data-wstat]").forEach(function (el) {
      var parts = (el.getAttribute("data-wstat") || "").split(":");
      if (parts[0] === id) el.textContent = workerStatText(cached, parts[1]);
    });
  }
  function ensureWorkerStats(item) {
    if (workerStatsCache[item.id] !== undefined) { paintWorkerStats(item.id); return Promise.resolve(); }
    workerStatsCache[item.id] = "loading";
    return C.api("GET", "/api/machines/" + encodeURIComponent(item.id) + "/edge-stats")
      .then(function (res) {
        workerStatsCache[item.id] = res.data && res.data.ok ? res.data.stats : null;
        paintWorkerStats(item.id);
      })
      .catch(function () { workerStatsCache[item.id] = null; paintWorkerStats(item.id); });
  }
  function fillWorkerStats() {
    if (activeTab !== "edge") return;
    state.items.forEach(function (item) {
      if (item.kind === "worker") ensureWorkerStats(item);
    });
  }
  function assetRecord(kind, entry) {
    if (kind === "zones") return C.record({ id: entry.name, title: entry.name, facts: [["状态", C.escapeHtml(entry.status || "—")], ["套餐", C.escapeHtml(entry.plan || "—")]] });
    if (kind === "d1") return C.record({ id: entry.uuid || entry.name, title: entry.name, facts: [["大小", fmtSize(entry.file_size)], ["创建时间", C.escapeHtml(entry.created_at ? String(entry.created_at).slice(0, 10) : "—")]] });
    if (kind === "r2") return C.record({ id: entry.name, title: entry.name, facts: [["创建时间", C.escapeHtml(entry.created_at ? String(entry.created_at).slice(0, 10) : "—")], ["区域", C.escapeHtml(entry.location || "—")]] });
    if (kind === "vdomains") return C.record({ id: entry.name, title: entry.name, facts: [["创建时间", C.escapeHtml(entry.created_at ? String(entry.created_at).slice(0, 10) : "—")]] });
    if (kind === "deployments") {
      var facts = [
        ["地址", copyUrlHtml(entry.url)],
        ["时间", C.escapeHtml(relTime(entry.created_at) || "—")],
      ];
      if (entry.branch) facts.push(["分支", C.escapeHtml(entry.branch)]);
      if (entry.commit_message) facts.push(["提交", C.escapeHtml(entry.commit_message)]);
      return C.record({
        id: String(entry.name || "") + String(entry.url || entry.created_at || ""),
        title: entry.name || entry.url || "未命名部署",
        statusHtml: vercelStateHtml(entry.state),
        facts: facts,
        actions: entry.url ? "<button type=\"button\" class=\"secondary\" data-wopen=\"" + C.escapeHtml(entry.url) + "\">打开</button>" : "",
      });
    }
    return C.record({ id: entry.id, title: entry.title || entry.id, facts: [["ID", "<span class=\"copy-text\" tabindex=\"0\" role=\"button\" data-copy=\"" + C.escapeHtml(entry.id) + "\" data-label=\"" + C.escapeHtml(entry.id) + "\" title=\"点击复制\">" + C.escapeHtml(entry.id) + "</span>"]] });
  }
  function copyWorkerConfig(item, btn) {
    btn.disabled = true;
    C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/reveal")
      .then(function (result) {
        if (!result.data || !result.data.ok || !result.data.reveal || !result.data.reveal.secret) {
          C.toast("还没有保存 API 令牌，未复制");
          return;
        }
        var lines = [];
        lines.push("名称：" + item.name);
        if ((item.platform || "cloudflare") === "vercel") {
          lines.push("平台：Vercel");
          lines.push("Team ID：" + (item.team_id || "个人账号"));
        } else {
          lines.push("平台：Cloudflare");
          lines.push("Cloudflare 账号：" + (item.cf_account_id || "未填写"));
        }
        lines.push("API 令牌：" + result.data.reveal.secret);
        return C.copyText(lines.join("\n")).then(function () { C.toast("配置已复制"); });
      })
      .catch(function () { C.toast("复制失败，请稍后重试"); })
      .then(function () { btn.disabled = false; });
  }

  function syncWorkerEntry(item, btn) {
    btn.disabled = true;
    btn.textContent = "同步中…";
    delete workerStatsCache[item.id];
    ensureWorkerStats(item).then(function () {
      btn.disabled = false;
      btn.textContent = "同步";
      C.toast("「" + item.name + "」已同步最新用量");
    });
  }

  function openWorkerPanel(item, startTab) {
    var isVercel = (item.platform || "cloudflare") === "vercel";
    var tabs = isVercel
      ? [["account", "账号信息"], ["vdomains", "域名"], ["workers", "项目"], ["deployments", "部署"]]
      : [["account", "账号信息"], ["zones", "域名"], ["workers", "Workers"], ["d1", "D1"], ["r2", "R2"], ["kv", "KV"]];
    var bar = tabs.map(function (t) {
      return "<button type=\"button\" class=\"wp-tab\" data-wtab=\"" + t[0] + "\" aria-selected=\"" + (t[0] === startTab ? "true" : "false") + "\">" + t[1] + "</button>";
    }).join("");
    var ctrl = C.openFormDialog({
      title: item.name,
      size: "lg",
      bodyHtml: "<div class=\"wp-tabs\" role=\"tablist\">" + bar + "</div><div class=\"wp-pane\"></div>",
      submitLabel: "关闭",
      onSubmit: function (c) { c.close(); },
    });
    ctrl.dialog.addEventListener("click", handleClick);
    var pane = ctrl.dialog.querySelector(".wp-pane");
    function accountPane() {
      var id = C.escapeHtml(item.id);
      var facts =
        "<div><dt>平台</dt><dd>" + (isVercel ? "Vercel" : "Cloudflare") + "</dd></div>" +
        (isVercel
          ? "<div><dt>Team ID</dt><dd>" + C.escapeHtml(item.team_id || "个人账号") + "</dd></div>"
          : "<div><dt>Cloudflare 账号</dt><dd>" + C.escapeHtml(item.cf_account_id || "未填写") + "</dd></div>") +
        "<div><dt>API 令牌</dt><dd>" + (item.has_api_token ? workerTokenHtml(item, true) : "未填写") + "</dd></div>" +
        "<div><dt>更新时间</dt><dd>" + C.escapeHtml(C.formatMinute(item.updated_at) || "—") + "</dd></div>";
      var statRows = isVercel
        ? "<div><dt>项目总量</dt><dd>" + workerStatSpan(item, "projects") + "</dd></div>" +
          "<div><dt>域名数量</dt><dd>" + workerStatSpan(item, "vdomains") + "</dd></div>" +
          "<div><dt>最近部署</dt><dd>" + workerStatSpan(item, "deploy") + "</dd></div>" +
          "<div><dt>用户名</dt><dd>" + workerStatSpan(item, "vuser") + "</dd></div>" +
          "<div><dt>邮箱</dt><dd>" + workerStatSpan(item, "vemail") + "</dd></div>" +
          "<div><dt>姓名</dt><dd>" + workerStatSpan(item, "vname") + "</dd></div>" +
          (item.team_id
            ? "<div><dt>团队名称</dt><dd>" + workerStatSpan(item, "vteam") + "</dd></div>" +
              "<div><dt>团队套餐</dt><dd>" + workerStatSpan(item, "vplan") + "</dd></div>"
            : "")
        : "<div><dt>Workers 总量</dt><dd>" + workerStatSpan(item, "workers") + "</dd></div>" +
          "<div><dt>Workers 用量</dt><dd>" + workerStatSpan(item, "requests") + "</dd></div>" +
          "<div><dt>D1 数据库</dt><dd>" + workerStatSpan(item, "d1") + "</dd></div>" +
          "<div><dt>域名数量</dt><dd>" + workerStatSpan(item, "zones") + "</dd></div>";
      var stats = "<div class=\"manage-info-card\"><dl class=\"kv\">" + statRows + "</dl></div>";
      pane.innerHTML =
        (item.has_api_token ? C.credentialNotice() : "") +
        "<div class=\"manage-info-card\"><dl class=\"kv\">" + facts + "</dl></div>" + stats +
        "<div class=\"manage-actions\">" +
        "<button type=\"button\" class=\"secondary\" data-mact=\"group\" data-kind=\"worker\" data-id=\"" + id + "\">设置分组</button>" +
        "<button type=\"button\" class=\"secondary\" data-mact=\"edit\" data-kind=\"worker\" data-id=\"" + id + "\">编辑</button>" +
        "<button type=\"button\" class=\"danger\" data-confirm-delete data-delete-label=\"删除服务商\" data-mact=\"delete\" data-kind=\"worker\" data-id=\"" + id + "\">删除</button>" +
        "</div>";
      ensureWorkerStats(item);
    }
    function assetsPane(kind) {
      pane.innerHTML = C.emptyState("正在读取", "");
      C.api("GET", "/api/machines/" + encodeURIComponent(item.id) + "/edge-assets?kind=" + kind)
        .then(function (res) {
          if (!res.data || !res.data.ok) { pane.innerHTML = C.emptyState("读取失败", (res.data && res.data.error) || "请稍后重试"); return; }
          var items = res.data.items || [];
          if (!items.length) { pane.innerHTML = C.emptyState("暂无数据", "拉取于 " + (C.formatMinute(res.data.fetched_at) || "刚刚")); return; }
          var rows = items.map(function (entry) { return assetRecord(kind, entry); }).join("");
          pane.innerHTML = "<p class=\"subtle\">拉取于 " + C.escapeHtml(C.formatMinute(res.data.fetched_at) || "刚刚") + "，共 " + items.length + " 个</p>" + C.list(rows);
        })
        .catch(function () { pane.innerHTML = C.emptyState("读取失败", "网络异常，请重试"); });
    }
    function show(key) {
      ctrl.dialog.querySelectorAll("[data-wtab]").forEach(function (b) {
        b.setAttribute("aria-selected", b.getAttribute("data-wtab") === key ? "true" : "false");
      });
      if (key === "account") { accountPane(); return; }
      if (key === "workers") { mountWorkersList(pane, item); return; }
      assetsPane(key);
    }
    ctrl.dialog.addEventListener("click", function (event) {
      var tab = event.target instanceof Element ? event.target.closest("[data-wtab]") : null;
      if (tab) show(tab.getAttribute("data-wtab"));
    });
    show(startTab || "account");
  }

  function mountWorkersList(container, item) {
    if (!item.has_api_token) {
      container.innerHTML = C.emptyState("还没有保存 API 令牌", item.platform === "vercel" ? "先在编辑里补上 API 令牌，再来查看名下项目" : "先在编辑里补上 Cloudflare 账号 ID 与 API 令牌，再来查看名下 Workers");
      return;
    }
    var listState = { subdomain: "", accountId: item.cf_account_id || "", platform: item.platform || "cloudflare" };
    function workerActions(w) {
      if (listState.platform === "vercel") return "";
      var btns = "";
      if (listState.subdomain) {
        btns += "<button type=\"button\" class=\"secondary\" data-wact=\"visit\" data-url=\"" + C.escapeHtml("https://" + w.name + "." + listState.subdomain + ".workers.dev") + "\">访问</button>";
      }
      if (listState.accountId) {
        btns += "<button type=\"button\" class=\"secondary\" data-wact=\"console\" data-url=\"" + C.escapeHtml("https://dash.cloudflare.com/" + listState.accountId + "/workers/services/view/" + w.name + "/production") + "\">控制台</button>";
      }
      btns += "<button type=\"button\" class=\"danger\" data-confirm-delete data-delete-label=\"删除 Worker\" data-delete-effect=\"该 Worker 将停止提供服务\" data-wact=\"delete\" data-name=\"" + C.escapeHtml(w.name) + "\">删除</button>";
      return btns;
    }
    function loadWorkers() {
      C.api("POST", "/api/machines/" + encodeURIComponent(item.id) + "/edges")
        .then(function (result) {
          if (!result.data || !result.data.ok) {
            container.innerHTML = (C.emptyState("读取失败", (result.data && result.data.error) || "请稍后重试"));
            return;
          }
          if (result.data.platform) listState.platform = result.data.platform;
          if (result.data.account_id) listState.accountId = result.data.account_id;
          if (result.data.subdomain) listState.subdomain = result.data.subdomain;
          var workers = result.data.workers || [];
          if (!workers.length) {
            container.innerHTML = (C.emptyState(item.platform === "vercel" ? "这个账号下还没有项目" : "这个账号下还没有 Workers", "拉取于 " + (C.formatMinute(result.data.fetched_at) || "刚刚")));
            return;
          }
          var rows = workers.map(function (w) {
            var modified = w.modified_on ? String(w.modified_on).slice(0, 10) + " " + String(w.modified_on).slice(11, 16) : "未记录";
            var wfacts = [];
            if (w.meta) wfacts.push(["框架", C.escapeHtml(w.meta)]);
            if (w.deploy_at) wfacts.push(["最近部署", C.escapeHtml(relTime(w.deploy_at) || "—")]);
            else wfacts.push(["更新时间", C.escapeHtml(modified)]);
            if (w.domain) wfacts.push(["域名", copyUrlHtml(w.domain)]);
            return C.record({ id: w.name, title: w.name, facts: wfacts, actions: workerActions(w) });
          }).join("");
          container.innerHTML = (
            "<p class=\"subtle\">拉取于 " + C.escapeHtml(C.formatMinute(result.data.fetched_at) || "刚刚") + "，共 " + workers.length + " 个</p>" + C.list(rows)
          );
        })
        .catch(function () {
          container.innerHTML = (C.emptyState("读取失败", "网络异常，请重试"));
        });
    }
    container.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var btn = target.closest("[data-wact]");
      if (!btn) return;
      var act = btn.getAttribute("data-wact");
      if (act === "visit" || act === "console") {
        window.open(btn.getAttribute("data-url"), "_blank", "noopener");
        return;
      }
      if (act === "delete") {
        var wname = btn.getAttribute("data-name");
        btn.disabled = true;
        C.api("DELETE", "/api/machines/" + encodeURIComponent(item.id) + "/edges/" + encodeURIComponent(wname))
          .then(function (res) {
            if (res.data && res.data.ok) {
              C.toast("已删除 Worker「" + wname + "」");
              loadWorkers();
            } else {
              btn.disabled = false;
              C.toast((res.data && res.data.error) || "删除 Worker 失败，Worker 仍保留");
            }
          })
          .catch(function () {
            btn.disabled = false;
            C.toast("删除 Worker 失败：网络异常");
          });
      }
    });
    container.innerHTML = C.emptyState("正在读取", "");
    loadWorkers();
  }

  // ---- 代理（MiSub）：只展示 MiSub API 返回的数据，快照存 D1 ----

  var MISUB_SEGMENTS = [
    ["all", "全部节点"],
    ["subscriptions", "机场订阅"],
    ["profiles", "订阅组"],
  ];
  var misubSegment = "all";
  var misubFilter = { q: "", protocol: "", region: "" };
  var MISUB_PAGE = 200;
  var misubShowLimit = MISUB_PAGE;
  var misubTokens = {};
  var misubCooldownTimer = 0;

  var MISUB_REGIONS = {
    HK: "香港", MO: "澳门", TW: "台湾", JP: "日本", SG: "新加坡", KR: "韩国", US: "美国", GB: "英国",
    DE: "德国", FR: "法国", NL: "荷兰", CA: "加拿大", AU: "澳大利亚", RU: "俄罗斯", ID: "印尼", IN: "印度",
    TR: "土耳其", MY: "马来西亚", TH: "泰国", VN: "越南", PH: "菲律宾", AE: "阿联酋", AR: "阿根廷",
    BR: "巴西", MX: "墨西哥", IT: "意大利", ES: "西班牙", CH: "瑞士", SE: "瑞典", IE: "爱尔兰",
    PL: "波兰", IL: "以色列", ZA: "南非", CN: "中国",
  };

  function misubFlag(code) {
    if (!/^[A-Z]{2}$/.test(code || "")) return "";
    return String.fromCodePoint(0x1f1e6 + code.charCodeAt(0) - 65, 0x1f1e6 + code.charCodeAt(1) - 65);
  }

  function misubRegionName(code) {
    return code ? MISUB_REGIONS[code] || code : "未识别";
  }

  function twoDigit(number) {
    return String(number).padStart(2, "0");
  }

  function fmtLocalTime(value) {
    if (value == null || value === "") return "—";
    var time = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(time)) {
      var parsed = new Date(value);
      if (Number.isNaN(parsed.getTime())) return "—";
      time = parsed.getTime();
    } else if (time < 1e12) {
      time = time * 1000;
    }
    var date = new Date(time);
    if (Number.isNaN(date.getTime())) return "—";
    return date.getFullYear() + "-" + twoDigit(date.getMonth() + 1) + "-" + twoDigit(date.getDate()) + " " + twoDigit(date.getHours()) + ":" + twoDigit(date.getMinutes());
  }

  function fmtDate(value) {
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.getFullYear() + "-" + twoDigit(date.getMonth() + 1) + "-" + twoDigit(date.getDate());
  }

  // 全站文件体积口径只有 KB/MB/GB，不出现 B。
  function fmtBytes(value) {
    var bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
    if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + " GB";
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
    if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
    return "0 KB";
  }

  function misubCount(value) {
    var count = Number(value);
    return Number.isFinite(count) && count > 0 ? count : 0;
  }

  function misubConnections() {
    return state.misubMeta && Array.isArray(state.misubMeta.connections) ? state.misubMeta.connections : [];
  }

  function misubActiveId() {
    return (state.misubMeta && state.misubMeta.active_id) || "";
  }

  function findMisubConn(id) {
    var found = null;
    misubConnections().forEach(function (entry) { if (entry.id === id) found = entry; });
    return found;
  }

  function misubActiveConn() {
    return findMisubConn(misubActiveId());
  }

  function misubConfig() {
    return (state.misubMeta && state.misubMeta.config) || {};
  }

  function misubVaultState() {
    return (state.misubMeta && state.misubMeta.vault_key_state) || "";
  }

  function misubSyncInfo() {
    return (state.misub && state.misub.sync) || (state.misubMeta && state.misubMeta.sync) || null;
  }

  function misubIntervalLabel(hours) {
    var h = Number(hours);
    return h > 0 ? "每 " + h + " 小时" : "不自动同步";
  }

  function misubCooling(ts) {
    return !!ts && Number(ts) > Date.now();
  }

  function misubTestSummary(conn) {
    if (!conn || !conn.last_test_at) return "未测试";
    return (conn.last_test_ok ? "成功" : "失败") + " · " + fmtLocalTime(conn.last_test_at);
  }

  // ---- 数据加载 ----

  function applyMisubMeta(res) {
    state.misubMetaLoaded = true;
    if (!res || !res.data || !res.data.ok) {
      state.misubMeta = null;
      state.misubSnapshotLoading = false;
      state.misubError = (res && res.data && res.data.error) || "MiSub 读取失败";
      return;
    }
    var data = res.data;
    var hadMetaError = !state.misubMeta;
    var previousActive = misubActiveId();
    state.misubMeta = data;
    if (hadMetaError) state.misubError = "";
    if (!data.active_id || (previousActive && previousActive !== data.active_id)) {
      state.misub = null;
      state.misubSnapshotLoaded = false;
      state.misubSnapshotLoading = false;
      state.misubError = "";
    }
  }

  function reloadMisubMeta() {
    return C.api("GET", "/api/misub?meta=1")
      .then(function (res) {
        applyMisubMeta(res);
        render();
        if (misubPanelCtrl && misubPanelCtrl.dialog.open) paintMisubPanel();
        maybeLoadMisubSnapshot();
      })
      .catch(function () {});
  }

  function maybeLoadMisubSnapshot() {
    if (activeTab !== "proxy") return;
    if (!state.misubMetaLoaded || !misubActiveConn()) return;
    if (state.misubSnapshotLoaded || state.misubSnapshotLoading) return;
    loadMisubSnapshot(false, false);
  }

  function loadMisubSnapshot(fresh, force) {
    if (!misubActiveConn()) return Promise.resolve();
    if (state.misubSnapshotLoading) return Promise.resolve();
    if (state.misubSnapshotLoaded && !force) return Promise.resolve();
    var requestActive = misubActiveId();
    state.misubSnapshotLoading = true;
    if (!state.misub) state.misubError = "";
    render();
    return C.api("GET", "/api/misub")
      .then(function (res) {
        if (misubActiveId() !== requestActive) return;
        state.misubSnapshotLoading = false;
        if (res && res.data && res.data.ok) {
          state.misub = res.data;
          state.misubSnapshotLoaded = true;
          state.misubError = "";
          if (state.misubMeta) {
            if (Array.isArray(res.data.connections)) state.misubMeta.connections = res.data.connections;
            if (typeof res.data.active_id === "string") state.misubMeta.active_id = res.data.active_id;
            if (res.data.sync) state.misubMeta.sync = res.data.sync;
          }
          if (misubPanelCtrl && misubPanelCtrl.dialog.open) paintMisubPanel();
        } else {
          state.misubError = (res && res.data && res.data.error) || "MiSub 读取失败";
        }
        render();
      })
      .catch(function () {
        if (misubActiveId() !== requestActive) return;
        state.misubSnapshotLoading = false;
        state.misubError = "MiSub 读取失败";
        render();
      });
  }

  // ---- 同步 ----

  function scheduleMisubCooldownRepaint(ts) {
    if (!misubCooling(ts)) return;
    if (misubCooldownTimer) clearTimeout(misubCooldownTimer);
    misubCooldownTimer = setTimeout(function () {
      misubCooldownTimer = 0;
      if (activeTab === "proxy") render();
    }, Math.min(Number(ts) - Date.now() + 500, 6 * 60 * 1000));
  }

  function misubSyncButtonHtml(cls) {
    var sync = misubSyncInfo();
    var next = sync && sync.next_manual_at;
    if (misubCooling(next)) {
      scheduleMisubCooldownRepaint(next);
      var minutes = Math.max(1, Math.ceil((Number(next) - Date.now()) / 60000));
      return '<button type="button" class="' + cls + '" data-misub-sync disabled>' + minutes + " 分钟后可同步</button>";
    }
    return '<button type="button" class="' + cls + '" data-misub-sync>同步</button>';
  }

  function misubSyncNow(button) {
    if (!button || button.disabled) return;
    button.disabled = true;
    button.textContent = "同步中…";
    C.api("POST", "/api/misub/sync")
      .then(function (res) {
        var data = res.data || {};
        if (!data.ok) C.toast(data.error || "同步失败", "danger");
        else if (!data.sync_ok) C.toast("同步失败：" + (data.error || "未知错误"), "danger");
        else C.toast("已同步");
        return loadMisubSnapshot(false, true);
      })
      .catch(function () {
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = "同步";
        }
        C.toast("同步失败", "danger");
      });
  }

  function misubRefreshAction(kind, id, button) {
    if (!id || !button || button.disabled) return;
    button.disabled = true;
    var path = kind === "profile" ? "/api/misub/profiles/" : "/api/misub/subscriptions/";
    C.api("POST", path + encodeURIComponent(id) + "/refresh")
      .then(function (res) {
        var data = res.data || {};
        if (!data.ok) {
          if (button.isConnected) button.disabled = false;
          C.toast(data.error || "刷新失败", "danger");
          return;
        }
        if (data.last_error) C.toast("MiSub 刷新失败：" + data.last_error, "danger");
        else C.toast("已刷新");
        return loadMisubSnapshot(false, true);
      })
      .catch(function () {
        if (button.isConnected) button.disabled = false;
        C.toast("刷新失败", "danger");
      });
  }

  // ---- 页面 ----

  function misubSegmented() {
    var data = state.misub || {};
    var counts = {
      all: (data.manual_nodes || []).length,
      subscriptions: (data.subscriptions || []).length,
      profiles: (data.profiles || []).length,
    };
    return (
      '<div class="segmented misub-segmented" role="group" aria-label="MiSub 列表">' +
      MISUB_SEGMENTS.map(function (option) {
        return (
          '<button type="button" class="segment" data-misub-seg="' + option[0] + '" aria-pressed="' +
          (misubSegment === option[0] ? "true" : "false") + '">' + option[1] + " " + counts[option[0]] + "</button>"
        );
      }).join("") +
      "</div>"
    );
  }

  function misubCountBy(nodes, keyOf) {
    var map = {};
    var order = [];
    nodes.forEach(function (node) {
      var key = keyOf(node);
      if (!(key in map)) {
        map[key] = 0;
        order.push(key);
      }
      map[key]++;
    });
    order.sort(function (a, b) { return map[b] - map[a]; });
    return order.map(function (key) { return [key, map[key]]; });
  }

  function misubChipRow(label, field, options, current, total) {
    if (options.length < 2 && !current) return "";
    return (
      '<div class="misub-chip-row"><span class="misub-chip-label">' + C.escapeHtml(label) + "</span>" +
      '<div class="segmented misub-chips" role="group" aria-label="' + C.escapeHtml(label) + '">' +
      '<button type="button" class="segment" data-misub-filter="' + field + '" data-value="" aria-pressed="' +
      (current ? "false" : "true") + '">全部 ' + total + "</button>" +
      options
        .map(function (opt) {
          return (
            '<button type="button" class="segment" data-misub-filter="' + field + '" data-value="' + C.escapeHtml(opt[0]) +
            '" aria-pressed="' + (current === opt[0] ? "true" : "false") + '">' + opt[1] + "</button>"
          );
        })
        .join("") +
      "</div></div>"
    );
  }

  function misubChipsHtml(nodes) {
    var protocols = misubCountBy(nodes, function (n) { return n.protocol || ""; })
      .filter(function (e) { return e[0]; })
      .map(function (e) { return [e[0], C.escapeHtml(e[0]) + " " + e[1]]; });
    var regions = misubCountBy(nodes, function (n) { return n.region || "_"; }).map(function (e) {
      var code = e[0] === "_" ? "" : e[0];
      var flag = misubFlag(code);
      return [e[0], (flag ? flag + " " : "") + C.escapeHtml(misubRegionName(code)) + " " + e[1]];
    });
    return misubChipRow("协议", "protocol", protocols, misubFilter.protocol, nodes.length) +
      misubChipRow("地区", "region", regions, misubFilter.region, nodes.length);
  }

  function misubNodeMatches(node) {
    if (misubFilter.protocol && (node.protocol || "") !== misubFilter.protocol) return false;
    if (misubFilter.region && (node.region || "_") !== misubFilter.region) return false;
    var q = (misubFilter.q || "").trim().toLowerCase();
    if (!q) return true;
    return [node.name, node.protocol, node.server, node.group, node.remarks, misubRegionName(node.region)]
      .join(" ").toLowerCase().indexOf(q) >= 0;
  }

  function misubNodeRow(node) {
    // 名称里已带旗帜就不再重复。
    var flag = /^[\uD83C][\uDDE6-\uDDFF]/.test(node.name || "") ? "" : misubFlag(node.region);
    var sub = [node.group, node.remarks].filter(Boolean).map(C.escapeHtml).join(" · ");
    return (
      '<li class="misub-node-row' + (node.enabled === false ? " is-disabled" : "") + '">' +
      '<span class="misub-node-main"><span class="misub-node-name">' +
      (flag ? '<span class="misub-flag" title="' + C.escapeHtml(misubRegionName(node.region)) + '">' + flag + "</span> " : "") +
      C.escapeHtml(node.name || "未命名节点") + "</span>" +
      (sub ? '<span class="misub-node-sub">' + sub + "</span>" : "") +
      (node.url ? '<span class="misub-node-link">' + copyValueHtml(node.url) + "</span>" : "") +
      "</span>" +
      '<span class="misub-node-proto">' + (node.protocol ? C.badge(node.protocol) : "") +
      (node.enabled === false ? C.badge("已停用", "warn") : "") + "</span>" +
      '<span class="misub-node-server">' + (node.server ? copyValueHtml(node.server) : "—") + "</span>" +
      "</li>"
    );
  }

  function misubRowsHtml(nodes) {
    var matched = nodes.filter(misubNodeMatches);
    if (!matched.length) return '<p class="subtle">没有符合条件的节点</p>';
    var shown = matched.slice(0, misubShowLimit);
    return (
      '<ul class="misub-node-list">' + shown.map(misubNodeRow).join("") + "</ul>" +
      (matched.length > shown.length
        ? '<div class="manage-actions"><button type="button" class="secondary" data-misub-more>再显示 ' +
          Math.min(MISUB_PAGE, matched.length - shown.length) + " 个</button></div>"
        : "")
    );
  }

  function misubSearchHtml(placeholder) {
    return C.pageSearch({
      extraClass: "misub-search",
      dataAttr: "data-misub-search",
      label: placeholder,
      value: misubFilter.q,
    });
  }

  function misubNodesViewHtml() {
    var nodes = (state.misub && state.misub.manual_nodes) || [];
    if (!nodes.length) return '<p class="subtle">没有手工节点</p>';
    return (
      misubSearchHtml("搜索名称、服务器、分组") +
      '<div data-misub-chips>' + misubChipsHtml(nodes) + "</div>" +
      '<div data-misub-rows>' + misubRowsHtml(nodes) + "</div>"
    );
  }

  function misubSubscriptionCard(item) {
    var used = (Number(item.upload) || 0) + (Number(item.download) || 0);
    var total = Number(item.total) || 0;
    var facts = [["节点", misubCount(item.node_count) + " 个"]];
    if (total > 0) facts.push(["流量", fmtBytes(used) + " / " + fmtBytes(total)]);
    var expire = Number(item.expire);
    var expired = false;
    if (Number.isFinite(expire) && expire > 0) {
      expired = expire * 1000 <= Date.now();
      facts.push(["到期", fmtDate(expire * 1000) + (expired ? "" : "（" + Math.ceil((expire * 1000 - Date.now()) / 86400000) + " 天）")]);
    }
    if (item.group) facts.push(["分组", C.escapeHtml(item.group)]);
    if (item.last_update) facts.push(["更新", fmtLocalTime(item.last_update)]);
    if (item.url) facts.push(["地址", copyValueHtml(item.url)]);
    var pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
    return C.record({
      id: item.id,
      title: item.name || "未命名订阅",
      className: "misub-sub-card",
      statusHtml: (item.enabled === false ? C.badge("已停用", "warn") : "") + (expired ? C.badge("已过期", "warn") : ""),
      extra:
        (total > 0 ? '<div class="misub-meter" aria-hidden="true"><div class="misub-meter-fill" style="width:' + pct.toFixed(1) + '%"></div></div>' : "") +
        (item.last_error ? '<p class="callout danger" role="alert">' + C.escapeHtml(item.last_error) + "</p>" : ""),
      facts: facts,
      actions: misubConfig().refresh_enabled
        ? C.refreshButton('data-mssub-refresh="' + C.escapeHtml(item.id) + '"', "让 MiSub 刷新")
        : "",
    });
  }

  function misubSubscriptionsViewHtml() {
    var subs = (state.misub && state.misub.subscriptions) || [];
    if (!subs.length) return '<p class="subtle">没有机场订阅</p>';
    var q = (misubFilter.q || "").trim().toLowerCase();
    var matched = q
      ? subs.filter(function (s) { return ((s.name || "") + " " + (s.group || "") + " " + (s.tags || []).join(" ")).toLowerCase().indexOf(q) >= 0; })
      : subs;
    return (
      (subs.length > 6 ? misubSearchHtml("搜索名称、分组") : "") +
      '<div data-misub-rows>' +
      (matched.length ? C.cardList(matched.map(misubSubscriptionCard).join("")) : '<p class="subtle">没有符合条件的订阅</p>') +
      "</div>"
    );
  }

  function misubProfileCard(item) {
    var facts = [
      ["节点", misubCount(item.total_nodes) + " 个"],
      ["组成", misubCount(item.subscription_count) + " 订阅 · " + misubCount(item.manual_count) + " 手工"],
    ];
    if (item.description) facts.push(["说明", C.escapeHtml(item.description)]);
    return C.record({
      id: item.id,
      title: item.name || "未命名订阅组",
      statusHtml: item.enabled === false ? C.badge("已停用", "warn") : "",
      facts: facts,
      actions: misubConfig().refresh_enabled
        ? C.refreshButton('data-msrefresh data-id="' + C.escapeHtml(item.id) + '"', "让 MiSub 刷新")
        : "",
    });
  }

  function misubList() {
    var data = state.misub || {};
    if (misubSegment === "subscriptions") return misubSubscriptionsViewHtml();
    if (misubSegment === "profiles") {
      return data.profiles && data.profiles.length ? C.cardList(data.profiles.map(misubProfileCard).join("")) : '<p class="subtle">没有订阅组</p>';
    }
    return misubNodesViewHtml();
  }

  function updateMisubRows() {
    var rows = document.querySelector("[data-misub-rows]");
    if (!rows) return updateMisubList();
    if (misubSegment === "subscriptions") {
      var holder = document.createElement("div");
      holder.innerHTML = misubSubscriptionsViewHtml();
      var fresh = holder.querySelector("[data-misub-rows]");
      if (fresh) rows.innerHTML = fresh.innerHTML;
      return;
    }
    var nodes = (state.misub && state.misub.manual_nodes) || [];
    var chips = document.querySelector("[data-misub-chips]");
    if (chips) chips.innerHTML = misubChipsHtml(nodes);
    rows.innerHTML = misubRowsHtml(nodes);
  }

  function updateMisubList() {
    var list = document.querySelector("[data-misub-list]");
    var focused = document.activeElement && document.activeElement.hasAttribute && document.activeElement.hasAttribute("data-misub-search");
    if (list) list.innerHTML = misubList();
    if (focused) {
      var input = document.querySelector("[data-misub-search]");
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
    var buttons = document.querySelectorAll("[data-misub-seg]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", buttons[i].getAttribute("data-misub-seg") === misubSegment ? "true" : "false");
    }
  }

  // 新增连接的字段：页面空状态和「添加服务商」弹窗共用。
  function misubAddFieldsHtml() {
    return (
      '<label>名称<input name="name" maxlength="60" autocomplete="off" placeholder="选填" /></label>' +
      '<label>MiSub 地址<input name="base_url" maxlength="2048" autocomplete="off" placeholder="https://" /></label>' +
      '<label>令牌<input name="token" data-secret-input maxlength="16384" autocomplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" placeholder="MiSub 系统设置 → External Management API" /></label>' +
      '<label>同步间隔（小时，0 为不自动）<input name="auto_interval_hours" type="number" inputmode="numeric" min="0" max="168" step="1" value="0" /></label>'
    );
  }

  function misubIntervalValue(form) {
    var raw = misubField(form, "auto_interval_hours");
    if (raw === "") return 6;
    var n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 168 ? n : null;
  }

  function misubConnectCard() {
    var vaultOn = misubVaultState() === "on";
    return C.section(
      "添加 MiSub",
      "",
      (vaultOn ? "" : '<p class="callout danger" role="alert">保险库未配置，暂时不能保存</p>') +
        '<form data-misub-add-form><div class="stack">' +
        misubAddFieldsHtml() +
        '<p class="callout danger" data-misub-error role="alert" hidden></p>' +
        '<div class="add-bar">' +
        '<button type="button" class="secondary" data-misub-test>测试连接</button>' +
        '<button type="submit" class="secondary"' + (vaultOn ? "" : " disabled") + ">保存</button>" +
        "</div></div></form>"
    );
  }

  function renderMisub() {
    if (!state.misubMetaLoaded) return C.section("MiSub", "", C.emptyState("正在加载", ""));
    if (!state.misubMeta) {
      return C.section(
        "MiSub",
        "",
        '<p class="callout danger" role="alert">' + C.escapeHtml(state.misubError || "MiSub 读取失败") + "</p>" +
          '<div class="manage-actions"><button type="button" class="secondary" data-misub-retry>重试</button></div>'
      );
    }
    var conn = misubActiveConn();
    if (!conn) return misubConnectCard();
    var title = conn.name || "MiSub";
    if (!state.misub) {
      if (state.misubError) {
        return C.section(title, "",
          '<p class="callout danger" role="alert">' + C.escapeHtml(state.misubError) + "</p>" +
            '<div class="manage-actions"><button type="button" class="secondary" data-misub-retry>重试</button></div>');
      }
      return C.section(title, "", C.emptyState("正在加载", ""));
    }
    var sync = state.misub.sync || {};
    var hint = sync.synced_at
      ? "同步于 " + fmtLocalTime(sync.synced_at) + " · " + misubIntervalLabel(sync.auto_interval_hours)
      : misubIntervalLabel(sync.auto_interval_hours);
    var error = sync.last_attempt_at && !sync.last_ok && sync.last_error
      ? '<p class="callout warn" role="status">上次同步失败（' + C.escapeHtml(fmtLocalTime(sync.last_attempt_at)) + "）：" + C.escapeHtml(sync.last_error) + "</p>"
      : "";
    if (!sync.synced_at) {
      return C.section(title, hint, error + '<div class="misub-never">' + C.emptyState("还没有同步", "") +
        '<div class="manage-actions">' + misubSyncButtonHtml("secondary") + "</div></div>");
    }
    var body = error + '<div class="stack">' + misubSegmented() + '<div data-misub-list>' + misubList() + "</div></div>";
    if (state.misubError) {
      body = '<p class="callout danger" role="alert">' + C.escapeHtml(state.misubError) + "</p>" + '<div class="misub-dim">' + body + "</div>";
    }
    return C.section(title, hint, body);
  }

  function misubField(form, name) {
    var input = form.querySelector('[name="' + name + '"]');
    return input ? input.value.trim() : "";
  }

  function setMisubFormError(form, message) {
    var box = form.querySelector("[data-misub-error]");
    if (!box) return;
    box.textContent = message || "";
    box.hidden = !message;
  }

  function testMisubConnection(form, button) {
    var baseUrl = misubField(form, "base_url");
    var token = misubField(form, "token");
    if (!baseUrl) return setMisubFormError(form, "请填写 MiSub 地址");
    if (!token) return setMisubFormError(form, "请填写令牌");
    setMisubFormError(form, "");
    button.disabled = true;
    C.api("POST", "/api/misub/test", { base_url: baseUrl, token: token })
      .then(function (res) {
        button.disabled = false;
        if (res.data && res.data.ok) C.toast("连接成功");
        else C.toast((res.data && res.data.error) || "连接失败", "danger");
      })
      .catch(function () {
        button.disabled = false;
        C.toast("连接失败", "danger");
      });
  }

  function createMisubConnection(form, makeActive, onError, onDone) {
    var baseUrl = misubField(form, "base_url");
    var token = misubField(form, "token");
    var interval = misubIntervalValue(form);
    if (!baseUrl) return onError("请填写 MiSub 地址");
    if (!token) return onError("请填写令牌");
    if (interval === null) return onError("同步间隔要填 0 到 168 的整数");
    return C.api("POST", "/api/misub/connections", {
      name: misubField(form, "name"),
      base_url: baseUrl,
      token: token,
      refresh_enabled: false,
      active: makeActive,
      auto_interval_hours: interval,
    })
      .then(function (res) {
        if (!res.data || !res.data.ok) return onError((res.data && res.data.error) || "添加 MiSub 失败，请重试");
        if (makeActive) {
          state.misub = null;
          state.misubSnapshotLoaded = false;
          state.misubError = "";
        }
        onDone(res.data.connection);
        return reloadMisubMeta().then(function () {
          if (misubPanelCtrl && misubPanelCtrl.dialog.open && misubPanelState && res.data.connection) {
            misubPanelState.selectedId = res.data.connection.id;
            paintMisubPanel();
          }
          if (makeActive && activeTab === "proxy") return loadMisubSnapshot(false, true);
        });
      })
      .catch(function () { onError("网络异常，请重试"); });
  }

  function saveMisubAddForm(form) {
    var submit = form.querySelector('button[type="submit"]');
    if (submit && submit.disabled) return;
    setMisubFormError(form, "");
    if (submit) submit.disabled = true;
    createMisubConnection(form, true, function (message) {
      if (submit) submit.disabled = false;
      setMisubFormError(form, message);
    }, function () { C.toast("已保存"); });
  }

  // ---- 服务商设置面板：左列表右详情，凭据明文显示，点文字复制 ----
  var misubPanelCtrl = null;
  var misubPanelState = null;

  function setMisubPanelNotice(text, isError) {
    if (misubPanelState) misubPanelState.notice = text ? { text: text, error: !!isError } : null;
    var el = misubPanelCtrl && misubPanelCtrl.bodyEl.querySelector("[data-misub-panel-status]");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-error", !!isError);
  }

  function misubPanelNoticeHtml() {
    var notice = misubPanelState && misubPanelState.notice;
    if (misubPanelState) misubPanelState.notice = null;
    return (
      '<p class="manage-status' + (notice && notice.error ? " is-error" : "") + '" data-misub-panel-status role="status">' +
      (notice ? C.escapeHtml(notice.text) : "") + "</p>"
    );
  }

  function misubTokenInner(id) {
    var entry = misubTokens[id];
    if (entry && entry.status === "ok") return copyValueHtml(entry.value);
    if (entry && entry.status === "error") return '<span class="copy-text" data-misub-token-retry="' + C.escapeHtml(id) + '">读取失败，点击重试</span>';
    if (!entry) ensureMisubToken(id);
    return "读取中";
  }

  function ensureMisubToken(id) {
    misubTokens[id] = { status: "loading", value: "" };
    C.api("GET", "/api/misub/connections/" + encodeURIComponent(id) + "/token")
      .then(function (res) {
        misubTokens[id] = res.data && res.data.ok && typeof res.data.token === "string"
          ? { status: "ok", value: res.data.token }
          : { status: "error", value: "" };
        paintMisubToken(id);
      })
      .catch(function () {
        misubTokens[id] = { status: "error", value: "" };
        paintMisubToken(id);
      });
  }

  function paintMisubToken(id) {
    if (!misubPanelCtrl) return;
    misubPanelCtrl.bodyEl.querySelectorAll("[data-misub-token-slot]").forEach(function (node) {
      if (node.getAttribute("data-misub-token-slot") === id) node.innerHTML = misubTokenInner(id);
    });
  }

  function misubPanelCardsHtml() {
    var conns = misubConnections();
    if (!conns.length) {
      return '<div class="conn-empty">' + C.emptyState("还没有数据源", "") +
        '<button type="button" class="add-button" data-misub-panel-add aria-label="添加数据源" title="添加数据源"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button></div>';
    }
    return C.cardList(
      conns.map(function (conn) {
        var selected = misubPanelState && misubPanelState.selectedId === conn.id;
        return C.record({
          id: conn.id,
          className: "conn-card" + (selected ? " is-selected" : ""),
          iconHtml: HMIcons.svg("icon-plug", "icon record-icon"),
          title: conn.name || "未命名连接",
          pill: "MiSub",
          corner: conn.id === misubActiveId() ? C.badge("当前", "accent") : "",
          facts: [["地址", C.escapeHtml(conn.base_url || "—")]],
          manage: "misubconn:" + conn.id,
        });
      }).join(""),
      true
    );
  }

  function misubDetailHtml(conn) {
    var cid = C.escapeHtml(conn.id);
    var isActive = conn.id === misubActiveId();
    var rows = [
      ["地址", copyValueHtml(conn.base_url || "")],
      ["令牌", '<span data-misub-token-slot="' + cid + '">' + misubTokenInner(conn.id) + "</span>"],
      ["测试", C.escapeHtml(misubTestSummary(conn)) + (conn.last_test_at && !conn.last_test_ok && conn.last_error ? "：" + C.escapeHtml(conn.last_error) : "")],
    ];
    var hours = conn.auto_interval_hours == null ? 0 : conn.auto_interval_hours;
    return (
      '<div class="conn-detail">' +
      C.credentialNotice() +
      C.manageInfoHead({ iconHtml: HMIcons.svg("icon-plug", "icon"), title: conn.name || "未命名连接", sub: "" }) +
      '<dl class="kv">' + rows.map(function (r) { return "<div><dt>" + r[0] + "</dt><dd>" + r[1] + "</dd></div>"; }).join("") + "</dl>" +
      '<div class="manage-actions">' +
      (isActive ? "" : '<button type="button" class="secondary" data-misub-activate="' + cid + '">设为当前</button>') +
      '<button type="button" class="secondary" data-misub-test-saved="' + cid + '">测试连接</button>' +
      "</div>" +
      '<section class="conn-section"><h3 class="conn-section-title">设置</h3>' +
      '<form data-misub-settings novalidate>' +
      '<label>名称<input name="name" maxlength="60" autocomplete="off" value="' + C.escapeHtml(conn.name || "") + '" /></label>' +
      '<label>MiSub 地址<input name="base_url" maxlength="2048" autocomplete="off" value="' + C.escapeHtml(conn.base_url || "") + '" /></label>' +
      '<label>新令牌<input name="token" data-secret-input maxlength="16384" autocomplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" placeholder="留空不改" /></label>' +
      '<label>同步间隔（小时，0 为不自动）<input name="auto_interval_hours" type="number" inputmode="numeric" min="0" max="168" step="1" value="' + C.escapeHtml(String(hours)) + '" /></label>' +
      '<label class="misub-check"><input type="checkbox" name="refresh_enabled"' + (conn.refresh_enabled ? " checked" : "") + " />允许让 MiSub 刷新订阅</label>" +
      '<div class="manage-actions"><button type="submit">保存</button></div>' +
      "</form></section>" +
      '<div class="manage-actions conn-danger-row"><button type="button" class="danger" data-misub-delete="' + cid + '">删除连接</button></div>' +
      "</div>"
    );
  }

  function misubPanelHtml() {
    var conns = misubConnections();
    var selected = misubPanelState && misubPanelState.selectedId ? findMisubConn(misubPanelState.selectedId) : null;
    if (!selected && conns.length) {
      selected = conns[0];
      if (misubPanelState) misubPanelState.selectedId = selected.id;
    }
    return (
      misubPanelNoticeHtml() +
      '<div class="conn-admin' + (selected ? " has-detail" : "") + '">' +
      '<div class="conn-list">' + misubPanelCardsHtml() + "</div>" +
      (selected ? misubDetailHtml(selected) : "") +
      "</div>"
    );
  }

  function paintMisubPanel() {
    if (!misubPanelCtrl) return;
    var slot = misubPanelCtrl.bodyEl.querySelector("[data-misub-panel]");
    if (slot) slot.innerHTML = misubPanelHtml();
  }

  function openMisubPanel() {
    misubTokens = {};
    misubPanelState = { selectedId: misubActiveId() || "", notice: null };
    misubPanelCtrl = C.openManageDialog({ title: "服务商设置", size: "lg", bodyHtml: '<div data-misub-panel></div>' });
    paintMisubPanel();
    misubPanelCtrl.dialog.addEventListener("click", handleMisubPanelClick);
    misubPanelCtrl.dialog.addEventListener("submit", handleMisubPanelSubmit);
  }

  function misubPanelRequest(method, path, body, button, okText, reloadSnapshot) {
    if (button) button.disabled = true;
    return C.api(method, path, body)
      .then(function (res) {
        if (!res.data || !res.data.ok) {
          if (button && button.isConnected) button.disabled = false;
          setMisubPanelNotice((res.data && res.data.error) || "没有保存成功，连接未改变，请重试", true);
          return null;
        }
        if (reloadSnapshot) {
          state.misub = null;
          state.misubSnapshotLoaded = false;
          state.misubError = "";
        }
        return reloadMisubMeta().then(function () {
          setMisubPanelNotice(okText, false);
          if (reloadSnapshot && activeTab === "proxy" && misubActiveConn()) return loadMisubSnapshot(false, true);
        }).then(function () { return res.data; });
      })
      .catch(function () {
        if (button && button.isConnected) button.disabled = false;
        setMisubPanelNotice("网络异常，请重试", true);
        return null;
      });
  }

  function submitMisubSettings(form) {
    var conn = misubPanelState && findMisubConn(misubPanelState.selectedId);
    if (!conn) return;
    var name = misubField(form, "name");
    var baseUrl = misubField(form, "base_url");
    var interval = misubIntervalValue(form);
    if (!name) return setMisubPanelNotice("请填写名称", true);
    if (!baseUrl) return setMisubPanelNotice("请填写 MiSub 地址", true);
    if (interval === null) return setMisubPanelNotice("同步间隔要填 0 到 168 的整数", true);
    var refreshInput = form.querySelector('[name="refresh_enabled"]');
    var body = { name: name, base_url: baseUrl, auto_interval_hours: interval, refresh_enabled: !!(refreshInput && refreshInput.checked) };
    var token = misubField(form, "token");
    if (token) body.token = token;
    var credsChanged = !!token || baseUrl !== conn.base_url;
    if (token) delete misubTokens[conn.id];
    misubPanelRequest("PATCH", "/api/misub/connections/" + encodeURIComponent(conn.id), body,
      form.querySelector('[type="submit"]'), "已保存", credsChanged && conn.id === misubActiveId());
  }

  function handleMisubPanelSubmit(event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute("data-misub-settings")) return;
    event.preventDefault();
    submitMisubSettings(form);
  }

  function handleMisubPanelClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text")) {
      var key = zone.getAttribute("data-manage") || "";
      if (key.indexOf("misubconn:") === 0 && misubPanelState) {
        misubPanelState.selectedId = key.slice("misubconn:".length);
        paintMisubPanel();
      }
      return;
    }
    if (target.closest("[data-misub-panel-add]")) return void openMisubAddDialog();
    var retry = target.closest("[data-misub-token-retry]");
    if (retry) {
      var rid = retry.getAttribute("data-misub-token-retry");
      delete misubTokens[rid];
      paintMisubToken(rid);
      return;
    }
    var activate = target.closest("[data-misub-activate]");
    if (activate && !activate.disabled) {
      misubPanelRequest("POST", "/api/misub/connections/" + encodeURIComponent(activate.getAttribute("data-misub-activate")) + "/activate",
        undefined, activate, "已设为当前", true);
      return;
    }
    var testBtn = target.closest("[data-misub-test-saved]");
    if (testBtn && !testBtn.disabled) {
      testBtn.disabled = true;
      C.api("POST", "/api/misub/connections/" + encodeURIComponent(testBtn.getAttribute("data-misub-test-saved")) + "/test")
        .then(function (res) {
          var data = res.data || {};
          var failed = !data.ok || (data.connection && data.connection.last_test_ok === false);
          return reloadMisubMeta().then(function () {
            setMisubPanelNotice(failed ? data.error || (data.connection && data.connection.last_error) || "连接失败" : "连接成功", failed);
          });
        })
        .catch(function () {
          if (testBtn.isConnected) testBtn.disabled = false;
          setMisubPanelNotice("网络异常，请重试", true);
        });
      return;
    }
    var del = target.closest("[data-misub-delete]");
    if (del && !del.disabled) {
      var conn = findMisubConn(del.getAttribute("data-misub-delete"));
      if (!conn) return;
      C.askConfirm({
        anchor: misubPanelCtrl.confirmSlot || del,
        title: "删除连接",
        text: "只删除「" + (conn.name || "未命名连接") + "」这个连接，MiSub 里的数据不受影响",
        confirmLabel: "删除连接",
        danger: true,
      }).then(function (yes) {
        if (!yes) return;
        if (misubPanelState) misubPanelState.selectedId = "";
        misubPanelRequest("DELETE", "/api/misub/connections/" + encodeURIComponent(conn.id), undefined, null, "已删除", conn.id === misubActiveId());
      });
    }
  }

  function openMisubAddDialog() {
    var vaultOn = misubVaultState() === "on";
    var ctrl = C.openFormDialog({
      title: "添加 MiSub",
      bodyHtml:
        (vaultOn ? "" : '<p class="callout danger" role="alert">保险库未配置，暂时不能保存</p>') +
        misubAddFieldsHtml() +
        '<label class="misub-check"><input type="checkbox" name="set_active" checked />设为当前</label>',
      actionsLeftHtml: '<button type="button" class="secondary" data-misub-add-test' + (vaultOn ? "" : " disabled") + ">测试连接</button>",
      submitLabel: "添加",
      onSubmit: function (c) {
        if (!vaultOn) return void c.setError("保险库未配置，暂时不能保存");
        var activeInput = c.form.querySelector('[name="set_active"]');
        c.setBusy(true);
        createMisubConnection(c.form, activeInput ? activeInput.checked : true, function (message) {
          c.setBusy(false);
          c.setError(message);
        }, function () {
          c.setBusy(false);
          c.close();
        });
      },
    });
    ctrl.dialog.addEventListener("click", function (event) {
      var target = event.target instanceof Element ? event.target.closest("[data-misub-add-test]") : null;
      if (target && !target.disabled) testMisubConnection(ctrl.form, target);
    });
  }

  // 页面上的 MiSub 点击；处理了返回 true。
  function handleMisubClick(target) {
    if (target.closest("[data-misub-connections]")) return openMisubPanel(), true;
    if (target.closest("[data-misub-add]")) return openMisubAddDialog(), true;
    if (target.closest("[data-misub-retry]")) {
      if (!state.misubMeta) reloadMisubMeta();
      else loadMisubSnapshot(false, true);
      return true;
    }
    var misubTest = target.closest("[data-misub-test]");
    if (misubTest) {
      var form = misubTest.closest("form");
      if (form && !misubTest.disabled) testMisubConnection(form, misubTest);
      return true;
    }
    var syncBtn = target.closest("[data-misub-sync]");
    if (syncBtn) return misubSyncNow(syncBtn), true;
    var profileRefresh = target.closest("[data-msrefresh]");
    if (profileRefresh) return misubRefreshAction("profile", profileRefresh.getAttribute("data-id"), profileRefresh), true;
    var subRefresh = target.closest("[data-mssub-refresh]");
    if (subRefresh) return misubRefreshAction("subscription", subRefresh.getAttribute("data-mssub-refresh"), subRefresh), true;
    var seg = target.closest("[data-misub-seg]");
    if (seg) {
      var next = seg.getAttribute("data-misub-seg") || "all";
      if (next !== misubSegment) {
        misubSegment = next;
        misubFilter = { q: "", protocol: "", region: "" };
        misubShowLimit = MISUB_PAGE;
      }
      updateMisubList();
      return true;
    }
    var chip = target.closest("[data-misub-filter]");
    if (chip) {
      misubFilter[chip.getAttribute("data-misub-filter")] = chip.getAttribute("data-value") || "";
      misubShowLimit = MISUB_PAGE;
      updateMisubRows();
      return true;
    }
    if (target.closest("[data-misub-more]")) {
      misubShowLimit += MISUB_PAGE;
      updateMisubRows();
      return true;
    }
    return false;
  }

  window.addEventListener("popstate", function () {
    if (!ownerPage.isConnected || !location.pathname.startsWith("/machines")) return;
    var next = tabFromUrl();
    if (activeTab === next) return;
    activeTab = next;
    render();
    maybeLoadMisubSnapshot();
  });

  var page = ownerPage;
  page.addEventListener("click", handleClick);
  page.addEventListener("submit", handleSubmit);
  page.addEventListener("input", function (event) {
    var t = event.target;
    if (!(t instanceof Element) || !t.hasAttribute("data-misub-search")) return;
    misubFilter.q = t.value;
    misubShowLimit = MISUB_PAGE;
    updateMisubRows();
  });

  function handleSubmit(event) {
    var form = event.target;
    if (!(form instanceof Element) || !form.hasAttribute("data-misub-add-form")) return;
    event.preventDefault();
    saveMisubAddForm(form);
  }

  function handleClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var tab = target.closest(".page-tab");
    if (tab) {
      activeTab = tab.getAttribute("data-tab");
      history.pushState(null, "", TAB_PATHS[activeTab] || "/machines");
      render();
      maybeLoadMisubSnapshot();
      return;
    }
    var provBtn = target.closest("[data-providers]");
    if (provBtn) return void openProvidersPanel();
    var addGroupBtn = target.closest("[data-add-group]");
    if (addGroupBtn) { openMachineGroupManager(addGroupBtn); return; }
    var add = target.closest("[data-add]");
    if (add) {
      var addKind = add.getAttribute("data-add");
      if (addKind === "server") openServerDialog(null);
      else if (addKind === "host") openCloudWizard();
      else openItemDialog(addKind, null);
      return;
    }
    if (target.closest("[data-copy]")) return;
    if (handleMisubClick(target)) return;
    var connAdd = target.closest("[data-conn-add]");
    if (connAdd) {
      if (connPanelCtrl) connPanelCtrl.close();
      openCloudWizard();
      return;
    }
    var connRetry = target.closest("[data-conn-retry]");
    if (connRetry) {
      if (connPanelState && connPanelState.selectedId) fetchConnDevices(connPanelState.selectedId);
      return;
    }
    var credRetry = target.closest("[data-conn-cred-retry]");
    if (credRetry) {
      retryConnCred(credRetry.getAttribute("data-conn-cred-retry"));
      return;
    }
    var tokenRetry = target.closest("[data-worker-token-retry]");
    if (tokenRetry) {
      retryWorkerToken(tokenRetry.getAttribute("data-worker-token-retry"));
      return;
    }
    var miconBtn = target.closest("[data-micon]");
    if (miconBtn) {
      var miconItem = null;
      state.items.forEach(function (entry) {
        if (entry.id === miconBtn.getAttribute("data-id")) miconItem = entry;
      });
      if (miconItem) openOsIconPicker(miconItem, miconBtn);
      return;
    }
    var importOne = target.closest("[data-conn-import-one]");
    if (importOne) {
      importDevices([importOne.getAttribute("data-conn-import-one")], importOne);
      return;
    }
    var importBatch = target.closest("[data-conn-import]");
    if (importBatch && !importBatch.disabled) {
      var picked = [];
      if (connPanelCtrl) {
        connPanelCtrl.bodyEl.querySelectorAll("[data-conn-device]:checked").forEach(function (box) {
          picked.push(box.getAttribute("data-conn-device"));
        });
      }
      importDevices(picked, importBatch);
      return;
    }
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
      var manageKey = zone.getAttribute("data-manage") || "";
      if (manageKey.indexOf("provider:") === 0) {
        selectConnection(manageKey.slice("provider:".length));
        return;
      }
      openManage(manageKey);
      return;
    }
    var pwBtn = target.closest("[data-mpower]");
    if (pwBtn && !pwBtn.disabled) return void powerMachine(pwBtn);
    var portsBtn = target.closest("[data-mports]");
    if (portsBtn) return void openPortsDialog(portsBtn.getAttribute("data-id"));
    var keepBtn = target.closest("[data-mkeep]");
    if (keepBtn) return void openKeepaliveDialog(keepBtn.getAttribute("data-id"));
    var syncBtn = event.target.closest("[data-msync]");
    if (syncBtn && !syncBtn.disabled) return void syncMachine(syncBtn);
    var connBtn = target.closest("[data-conn]");
    if (connBtn) {
      var connId = connBtn.getAttribute("data-id");
      var connAct = connBtn.getAttribute("data-conn");
      var conn = null;
      state.connections.forEach(function (entry) { if (entry.id === connId) conn = entry; });
      if (conn) {
        if (connAct === "delete") deleteConnection(conn, connBtn);
        else connectionAction(conn, connAct, connBtn);
      }
      return;
    }
    var wopenBtn = target.closest("[data-wopen]");
    if (wopenBtn) {
      window.open(wopenBtn.getAttribute("data-wopen"), "_blank", "noopener");
      return;
    }
    var mact = target.closest("[data-mact]");
    if (mact) {
      var mkind = mact.getAttribute("data-kind");
      var mid = mact.getAttribute("data-id");
      var found = null;
      state.items.forEach(function (entry) { if (entry.id === mid) found = entry; });
      if (found) {
        var act = mact.getAttribute("data-mact");
        if (act === "probe") probeServer(found, mact);
        else if (act === "reveal") openRevealDialog(found);
        else if (act === "copyconfig") copyServerConfig(found, mact);
        else if (act === "workers") openWorkerPanel(found, "workers");
        else if (act === "snapshots") openSnapshotsDialog(found);
        else if (act === "wcopy") copyWorkerConfig(found, mact);
        else if (act === "wsync") syncWorkerEntry(found, mact);
        else if (act === "group") openGroupMoveDialog(found);
        else if (act === "edit") {
          if (mkind === "server") openServerDialog(found);
          else if (mkind === "host" && found.connection_id) openCloudAliasDialog(found);
          else openItemDialog(mkind, found);
        }
        else if (act === "delete") deleteMachine(mkind, found, mact);
      }
    }
  }
  render();
  load();
})();
