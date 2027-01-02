/* 文件预览共享层：统一存储空间、分享面板与公开分享页的预览逻辑与点击委托。
   支持图片、PDF、XLSX 表格（含多工作表切换与行列上限）、CSV/TSV 表格、
   Markdown 安全渲染、纯文本/代码只读预览及常见音视频；不支持的类型明确提示下载。
   渲染全程转义或走 textContent，杜绝 XSS；不发任何额外出站请求。 */
(function () {
  if (window.OpenMosPreview) return;

  var MAX_XLSX_BYTES = 15 * 1024 * 1024;
  var MAX_ENTRY_BYTES = 12 * 1024 * 1024;
  var MAX_SHARED_STRINGS_BYTES = 20 * 1024 * 1024;
  var MAX_TOTAL_INFLATED_BYTES = 32 * 1024 * 1024;
  var MAX_TABLE_ROWS = 500;
  var MAX_TABLE_COLS = 60;
  var MAX_TEXT_BYTES = 512 * 1024;
  var MAX_TEXT_CHARS = 200000;

  var IMAGE_EXTS = { png: 1, jpg: 1, jpeg: 1, gif: 1, webp: 1, svg: 1, avif: 1, bmp: 1, ico: 1 };
  var TEXT_EXTS = {
    txt: 1, log: 1, json: 1, xml: 1, yml: 1, yaml: 1, ini: 1, conf: 1, cfg: 1,
    toml: 1, sql: 1, css: 1, js: 1, mjs: 1, cjs: 1, ts: 1, tsx: 1, jsx: 1,
    sh: 1, py: 1, rb: 1, go: 1, rs: 1, html: 1, htm: 1,
  };
  var TEXT_MIMES = {
    "application/json": 1,
    "application/xml": 1,
    "application/x-yaml": 1,
    "application/yaml": 1,
    "application/javascript": 1,
    "application/sql": 1,
  };
  var MD_EXTS = { md: 1, markdown: 1 };
  var CSV_EXTS = { csv: 1, tsv: 1 };
  var AUDIO_EXTS = { mp3: 1, wav: 1, m4a: 1, ogg: 1, flac: 1, aac: 1 };
  var VIDEO_EXTS = { mp4: 1, webm: 1, mov: 1, ogv: 1 };
  var XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  var INTERACTIVE_SEL = "button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge, .storage-row-actions";

  function esc(value) {
    var C = window.HiveCommon;
    if (C && typeof C.escapeHtml === "function") return C.escapeHtml(value == null ? "" : String(value));
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function fmtSize(bytes) {
    if (!bytes) return "0 KB";
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1048576).toFixed(1) + " MB";
    return (bytes / 1073741824).toFixed(2) + " GB";
  }

  function fmtTime(ms) {
    var d = new Date(ms);
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function fileExt(name) {
    var s = String(name || "");
    var base = s.split(/[\\/]/).pop() || "";
    var dot = base.lastIndexOf(".");
    return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
  }

  function baseMime(contentType) {
    return String(contentType || "").split(";")[0].trim().toLowerCase();
  }

  function previewKind(file) {
    var type = baseMime(file && file.content_type);
    var ext = fileExt(file && file.name);
    if (type.indexOf("image/") === 0 || IMAGE_EXTS[ext]) return "image";
    if (type === "application/pdf" || ext === "pdf") return "pdf";
    if (type === XLSX_MIME || ext === "xlsx") return "xlsx";
    if (type === "text/csv" || type === "text/tab-separated-values" || CSV_EXTS[ext]) return "csv";
    if (type === "text/markdown" || type === "text/x-markdown" || MD_EXTS[ext]) return "markdown";
    if (type.indexOf("text/") === 0 || TEXT_MIMES[type] || TEXT_EXTS[ext]) return "text";
    if (type.indexOf("audio/") === 0 || AUDIO_EXTS[ext]) return "audio";
    if (type.indexOf("video/") === 0 || VIDEO_EXTS[ext]) return "video";
    return "other";
  }

  function isPreviewable(file) {
    return previewKind(file) !== "other";
  }

  function kindLabel(file) {
    var ext = fileExt(file && file.name);
    if (ext) return ext.toUpperCase().slice(0, 5);
    var kind = previewKind(file);
    var map = { image: "IMG", pdf: "PDF", xlsx: "XLSX", csv: "CSV", markdown: "MD", text: "TXT", audio: "音频", video: "视频" };
    return map[kind] || "FILE";
  }

  function unsupportedReason(file) {
    var ext = fileExt(file && file.name);
    if (ext === "xls") return "旧版表格格式暂不支持在线预览，请下载后查看";
    if (ext === "doc" || ext === "docx" || ext === "ppt" || ext === "pptx") return "此类文档暂不支持在线预览，请下载后查看";
    if (ext === "zip" || ext === "rar" || ext === "7z" || ext === "tar" || ext === "gz") return "压缩包暂不支持在线预览，请下载后解压查看";
    return "此文件类型暂不支持在线预览，可下载查看";
  }

  // ---- 流式限额读取（避免超大文本/压缩炸弹撑爆浏览器内存） ----------------

  async function readResponseLimited(response, maxBytes, signal) {
    if (!response.body || typeof response.body.getReader !== "function") {
      var buf = await response.arrayBuffer();
      var sliced = buf.byteLength > maxBytes;
      return { bytes: new Uint8Array(sliced ? buf.slice(0, maxBytes) : buf), truncated: sliced };
    }
    var reader = response.body.getReader();
    var chunks = [];
    var total = 0;
    var truncated = false;
    try {
      for (;;) {
        if (signal && signal.aborted) {
          await reader.cancel().catch(function () {});
          throw new DOMException("已取消", "AbortError");
        }
        var step = await reader.read();
        if (step.done) break;
        var chunk = step.value;
        if (!chunk || !chunk.byteLength) continue;
        if (total + chunk.byteLength > maxBytes) {
          var keep = maxBytes - total;
          if (keep > 0) {
            chunks.push(chunk.subarray(0, keep));
            total += keep;
          }
          truncated = true;
          await reader.cancel().catch(function () {});
          break;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      }
    } finally {
      try { reader.releaseLock(); } catch (e) {}
    }
    var out = new Uint8Array(total);
    var offset = 0;
    for (var i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return { bytes: out, truncated: truncated };
  }

  function decodeUtf8(bytes) {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch (e) {
      var out = "";
      for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
      return out;
    }
  }

  function isAttachmentResponse(response) {
    var disp = String(response.headers.get("content-disposition") || "").toLowerCase();
    return disp.indexOf("attachment") === 0;
  }

  // ---- 零依赖 ZIP / XLSX 解析器 ------------------------------------------

  function readU16(view, pos) { return view.getUint16(pos, true); }
  function readU32(view, pos) { return view.getUint32(pos, true); }

  function normalizeZipPath(raw) {
    var parts = String(raw || "").replace(/\\/g, "/").replace(/^\/+/, "").split("/");
    var clean = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg || seg === ".") continue;
      if (seg === "..") return null;
      clean.push(seg);
    }
    return clean.join("/");
  }

  function parseZipDirectory(bytes) {
    if (bytes.byteLength < 22) throw new Error("文件不是有效的表格压缩包");
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var minPos = Math.max(0, bytes.byteLength - 65557);
    var eocd = -1;
    for (var pos = bytes.byteLength - 22; pos >= minPos; pos--) {
      if (view.getUint32(pos, true) === 0x06054b50) {
        eocd = pos;
        break;
      }
    }
    if (eocd < 0) throw new Error("未找到表格目录结构，文件可能已损坏");
    var count = readU16(view, eocd + 10);
    var cdSize = readU32(view, eocd + 12);
    var cdOffset = readU32(view, eocd + 16);
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff || count === 0xffff) {
      throw new Error("暂不支持超大格式表格预览，请下载查看");
    }
    if (cdOffset + cdSize > bytes.byteLength) throw new Error("表格目录越界，文件可能已损坏");
    var entries = Object.create(null);
    var cursor = cdOffset;
    var decoder = new TextDecoder("utf-8", { fatal: false });
    for (var i = 0; i < count; i++) {
      if (cursor + 46 > bytes.byteLength || readU32(view, cursor) !== 0x02014b50) {
        throw new Error("表格目录记录损坏");
      }
      var flags = readU16(view, cursor + 8);
      var method = readU16(view, cursor + 10);
      var compSize = readU32(view, cursor + 20);
      var uncompSize = readU32(view, cursor + 24);
      var nameLen = readU16(view, cursor + 28);
      var extraLen = readU16(view, cursor + 30);
      var commentLen = readU16(view, cursor + 32);
      var localOffset = readU32(view, cursor + 42);
      if (cursor + 46 + nameLen > bytes.byteLength) throw new Error("表格条目名称越界");
      var rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
      var normName = normalizeZipPath(rawName);
      if (normName) {
        entries[normName] = {
          name: normName,
          flags: flags,
          method: method,
          compSize: compSize,
          uncompSize: uncompSize,
          localOffset: localOffset,
        };
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    return { bytes: bytes, view: view, entries: entries };
  }

  async function readZipEntryBytes(zip, entryName, maxBytes, budget) {
    var entry = zip.entries[entryName];
    if (!entry) return null;
    if (entry.flags & 1) throw new Error("加密的表格暂不支持在线预览，请下载查看");
    var pos = entry.localOffset;
    if (pos + 30 > zip.bytes.byteLength || readU32(zip.view, pos) !== 0x04034b50) {
      throw new Error("表格数据头损坏");
    }
    var nameLen = readU16(zip.view, pos + 26);
    var extraLen = readU16(zip.view, pos + 28);
    var dataStart = pos + 30 + nameLen + extraLen;
    var dataEnd = dataStart + entry.compSize;
    if (dataEnd > zip.bytes.byteLength) throw new Error("表格数据越界");
    var compressed = zip.bytes.subarray(dataStart, dataEnd);
    var inflated;
    if (entry.method === 0) {
      if (compressed.byteLength > maxBytes) throw new Error("表格内容超出预览体积上限，请下载查看");
      inflated = compressed;
    } else if (entry.method === 8) {
      if (typeof DecompressionStream !== "function") {
        throw new Error("当前浏览器不支持在线解析表格，请下载查看");
      }
      var stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      var reader = stream.getReader();
      var chunks = [];
      var total = 0;
      try {
        for (;;) {
          var res = await reader.read();
          if (res.done) break;
          var chunk = res.value;
          if (!chunk || !chunk.byteLength) continue;
          total += chunk.byteLength;
          if (total > maxBytes || budget.total + total > MAX_TOTAL_INFLATED_BYTES) {
            await reader.cancel().catch(function () {});
            throw new Error("表格解压后超出预览上限，请下载查看");
          }
          chunks.push(chunk);
        }
      } finally {
        try { reader.releaseLock(); } catch (e) {}
      }
      inflated = new Uint8Array(total);
      var off = 0;
      for (var i = 0; i < chunks.length; i++) {
        inflated.set(chunks[i], off);
        off += chunks[i].byteLength;
      }
    } else {
      throw new Error("表格使用了暂不支持的压缩方式，请下载查看");
    }
    budget.total += inflated.byteLength;
    return inflated;
  }

  function parseXml(text) {
    var doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) {
      throw new Error("表格 XML 结构异常，请下载查看");
    }
    return doc;
  }

  function childElements(node, localName) {
    var out = [];
    if (!node || !node.childNodes) return out;
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (child.nodeType === 1 && (!localName || child.localName === localName)) out.push(child);
    }
    return out;
  }

  function firstChildElement(node, localName) {
    if (!node || !node.childNodes) return null;
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (child.nodeType === 1 && child.localName === localName) return child;
    }
    return null;
  }

  function collectTextNodes(node) {
    var out = "";
    if (!node || !node.childNodes) return out;
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (child.nodeType !== 1) continue;
      if (child.localName === "rPh") continue;
      if (child.localName === "t") out += child.textContent || "";
      else if (child.localName === "r") {
        var rt = firstChildElement(child, "t");
        if (rt) out += rt.textContent || "";
      }
    }
    return out;
  }

  function colRefToIndex(ref) {
    var letters = String(ref || "").match(/^[A-Za-z]+/);
    if (!letters) return -1;
    var s = letters[0].toUpperCase();
    var idx = 0;
    for (var i = 0; i < s.length; i++) {
      idx = idx * 26 + (s.charCodeAt(i) - 64);
    }
    return idx - 1;
  }

  function resolveSheetPath(target) {
    var t = String(target || "").replace(/\\/g, "/");
    if (t.indexOf("/") === 0) return normalizeZipPath(t);
    return normalizeZipPath("xl/" + t);
  }

  function parseSharedStrings(xmlText) {
    var doc = parseXml(xmlText);
    var sis = doc.getElementsByTagNameNS("*", "si");
    var strings = new Array(sis.length);
    for (var i = 0; i < sis.length; i++) {
      strings[i] = collectTextNodes(sis[i]);
    }
    return strings;
  }

  function parseWorksheet(xmlText, sharedStrings) {
    var doc = parseXml(xmlText);
    var sheetData = doc.getElementsByTagNameNS("*", "sheetData")[0];
    if (!sheetData) return { rows: [], totalRows: 0, totalCols: 0, truncatedRows: false, truncatedCols: false };
    var rowEls = childElements(sheetData, "row");
    var rows = [];
    var totalRows = 0;
    var totalCols = 0;
    var maxCapturedCols = 0;
    var truncatedRows = false;
    var truncatedCols = false;
    var prevRowNum = 0;

    for (var r = 0; r < rowEls.length; r++) {
      var rowEl = rowEls[r];
      var rAttr = Number(rowEl.getAttribute("r") || 0);
      var rowNum = rAttr > 0 ? rAttr : prevRowNum + 1;
      prevRowNum = rowNum;
      if (rowNum > totalRows) totalRows = rowNum;

      var cellEls = childElements(rowEl, "c");
      var rowHasValue = false;
      var lastCol = -1;
      var cells = [];
      var prevColIdx = -1;

      for (var c = 0; c < cellEls.length; c++) {
        var cellEl = cellEls[c];
        var ref = cellEl.getAttribute("r") || "";
        var colIdx = colRefToIndex(ref);
        if (colIdx < 0) colIdx = prevColIdx + 1;
        prevColIdx = colIdx;
        if (colIdx + 1 > totalCols) totalCols = colIdx + 1;
        if (colIdx >= MAX_TABLE_COLS) {
          truncatedCols = true;
          continue;
        }
        var type = cellEl.getAttribute("t") || "";
        var val = "";
        if (type === "inlineStr") {
          var isEl = firstChildElement(cellEl, "is");
          val = isEl ? collectTextNodes(isEl) : "";
        } else {
          var vEl = firstChildElement(cellEl, "v");
          var raw = vEl ? (vEl.textContent || "") : "";
          if (type === "s") {
            var si = Number(raw);
            val = Number.isInteger(si) && si >= 0 && si < sharedStrings.length ? sharedStrings[si] : "";
          } else if (type === "b") {
            val = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
          } else {
            val = raw;
          }
        }
        if (val !== "") {
          rowHasValue = true;
          if (colIdx > lastCol) lastCol = colIdx;
        }
        if (rows.length < MAX_TABLE_ROWS) cells[colIdx] = val;
      }

      if (!rowHasValue) continue;
      if (rows.length >= MAX_TABLE_ROWS) {
        truncatedRows = true;
        continue;
      }
      if (lastCol + 1 > maxCapturedCols) maxCapturedCols = lastCol + 1;
      var normalized = new Array(lastCol + 1);
      for (var k = 0; k <= lastCol; k++) normalized[k] = cells[k] != null ? cells[k] : "";
      rows.push({ index: rowNum, cells: normalized });
    }

    var colCount = Math.min(maxCapturedCols, MAX_TABLE_COLS);
    for (var i = 0; i < rows.length; i++) {
      while (rows[i].cells.length < colCount) rows[i].cells.push("");
    }
    return {
      rows: rows,
      colCount: colCount,
      totalRows: totalRows,
      totalCols: totalCols,
      truncatedRows: truncatedRows,
      truncatedCols: truncatedCols,
    };
  }

  async function parseXlsxBuffer(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    var zip = parseZipDirectory(bytes);
    var budget = { total: 0 };

    var sharedStrings = [];
    var sstBytes = await readZipEntryBytes(zip, "xl/sharedStrings.xml", MAX_SHARED_STRINGS_BYTES, budget);
    if (sstBytes) sharedStrings = parseSharedStrings(decodeUtf8(sstBytes));

    var sheetSpecs = [];
    var wbBytes = await readZipEntryBytes(zip, "xl/workbook.xml", MAX_ENTRY_BYTES, budget);
    var relBytes = await readZipEntryBytes(zip, "xl/_rels/workbook.xml.rels", MAX_ENTRY_BYTES, budget);
    if (wbBytes) {
      var relMap = Object.create(null);
      if (relBytes) {
        var relDoc = parseXml(decodeUtf8(relBytes));
        var relEls = relDoc.getElementsByTagNameNS("*", "Relationship");
        for (var i = 0; i < relEls.length; i++) {
          var id = relEls[i].getAttribute("Id") || "";
          var target = relEls[i].getAttribute("Target") || "";
          if (id && target) relMap[id] = resolveSheetPath(target);
        }
      }
      var wbDoc = parseXml(decodeUtf8(wbBytes));
      var sheetEls = wbDoc.getElementsByTagNameNS("*", "sheet");
      for (var j = 0; j < sheetEls.length; j++) {
        var sEl = sheetEls[j];
        var sName = sEl.getAttribute("name") || ("工作表 " + (j + 1));
        var rid = sEl.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ||
          sEl.getAttribute("r:id") || "";
        var path = (rid && relMap[rid]) || ("xl/worksheets/sheet" + (j + 1) + ".xml");
        if (zip.entries[path]) sheetSpecs.push({ name: sName, path: path });
      }
    }
    if (!sheetSpecs.length) {
      var fallback = Object.keys(zip.entries).filter(function (k) {
        return /^xl\/worksheets\/[^/]+\.xml$/i.test(k);
      }).sort();
      for (var f = 0; f < fallback.length; f++) {
        sheetSpecs.push({ name: "工作表 " + (f + 1), path: fallback[f] });
      }
    }
    if (!sheetSpecs.length) throw new Error("未找到可预览的工作表");

    var sheets = [];
    for (var s = 0; s < sheetSpecs.length && s < 24; s++) {
      var spec = sheetSpecs[s];
      var sBytes = await readZipEntryBytes(zip, spec.path, MAX_ENTRY_BYTES, budget);
      if (!sBytes) continue;
      var parsed = parseWorksheet(decodeUtf8(sBytes), sharedStrings);
      parsed.name = spec.name;
      sheets.push(parsed);
    }
    if (!sheets.length) throw new Error("工作表读取失败");
    return sheets;
  }

  // ---- CSV / TSV 解析（RFC 4180） -----------------------------------------

  function parseDelimited(text, delimiter) {
    var rows = [];
    var totalRows = 0;
    var totalCols = 0;
    var maxCapturedCols = 0;
    var truncatedRows = false;
    var truncatedCols = false;
    var row = [];
    var field = "";
    var inQuotes = false;
    var src = String(text || "").replace(/^\uFEFF/, "");

    function pushRow() {
      if (row.length === 1 && row[0] === "" && !totalRows) {
        row = [];
        return;
      }
      totalRows++;
      if (row.length > totalCols) totalCols = row.length;
      if (rows.length >= MAX_TABLE_ROWS) {
        truncatedRows = true;
      } else {
        if (row.length > MAX_TABLE_COLS) {
          truncatedCols = true;
          row = row.slice(0, MAX_TABLE_COLS);
        }
        if (row.length > maxCapturedCols) maxCapturedCols = row.length;
        rows.push({ index: totalRows, cells: row });
      }
      row = [];
    }

    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"' && field === "") {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && src[i + 1] === "\n") i++;
        row.push(field);
        field = "";
        pushRow();
      } else {
        field += ch;
      }
    }
    if (field !== "" || row.length > 0) {
      row.push(field);
      pushRow();
    }
    for (var r = 0; r < rows.length; r++) {
      while (rows[r].cells.length < maxCapturedCols) rows[r].cells.push("");
    }
    return [{
      name: delimiter === "\t" ? "TSV" : "CSV",
      rows: rows,
      colCount: maxCapturedCols,
      totalRows: totalRows,
      totalCols: totalCols,
      truncatedRows: truncatedRows,
      truncatedCols: truncatedCols,
    }];
  }

  // ---- 安全表格渲染（全部 textContent，杜绝 XSS） --------------------------

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function renderNotice(text) {
    return el("div", "file-preview-notice", text);
  }

  function renderTablePreview(container, sheets, opts) {
    opts = opts || {};
    container.innerHTML = "";
    if (!sheets || !sheets.length) {
      container.append(renderNotice("未找到可预览的工作表"));
      return;
    }
    var active = 0;
    var tabsBar = null;
    var bodyHost = el("div", "file-preview-sheet-body");

    function paintSheet(index) {
      active = index;
      if (tabsBar) {
        tabsBar.querySelectorAll("button").forEach(function (btn, idx) {
          var sel = idx === active;
          btn.setAttribute("aria-selected", String(sel));
          btn.classList.toggle("is-active", sel);
        });
      }
      bodyHost.innerHTML = "";
      var sheet = sheets[active];
      var hints = [];
      if (opts.streamTruncated) hints.push("文件较大，仅解析前部内容");
      if (sheet.truncatedRows) hints.push("已预览前 " + MAX_TABLE_ROWS + " 行（共 " + sheet.totalRows + " 行）");
      if (sheet.truncatedCols) hints.push("已预览前 " + MAX_TABLE_COLS + " 列（共 " + sheet.totalCols + " 列）");
      if (hints.length) {
        bodyHost.append(renderNotice(hints.join(" · ") + "，完整内容请下载查看"));
      }
      if (!sheet.rows.length || !sheet.colCount) {
        bodyHost.append(el("p", "subtle file-preview-empty", "此工作表暂无内容"));
        return;
      }
      var wrap = el("div", "file-preview-table-wrap");
      var table = el("table", "file-preview-table");
      var thead = document.createElement("thead");
      var headTr = document.createElement("tr");
      var firstRow = sheet.rows[0];
      headTr.append(el("th", "file-preview-rownum", String(firstRow.index)));
      for (var h = 0; h < sheet.colCount; h++) {
        headTr.append(el("th", "", firstRow.cells[h] != null ? String(firstRow.cells[h]) : ""));
      }
      thead.append(headTr);
      table.append(thead);
      var tbody = document.createElement("tbody");
      for (var r = 1; r < sheet.rows.length; r++) {
        var rowData = sheet.rows[r];
        var tr = document.createElement("tr");
        tr.append(el("td", "file-preview-rownum", String(rowData.index)));
        for (var c = 0; c < sheet.colCount; c++) {
          tr.append(el("td", "", rowData.cells[c] != null ? String(rowData.cells[c]) : ""));
        }
        tbody.append(tr);
      }
      table.append(tbody);
      wrap.append(table);
      bodyHost.append(wrap);
    }

    if (sheets.length > 1) {
      tabsBar = el("div", "file-preview-sheets");
      tabsBar.setAttribute("role", "tablist");
      tabsBar.setAttribute("aria-label", "工作表切换");
      sheets.forEach(function (sheet, idx) {
        var btn = el("button", "file-preview-sheet-tab", sheet.name);
        btn.type = "button";
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", String(idx === 0));
        btn.addEventListener("click", function () { paintSheet(idx); });
        tabsBar.append(btn);
      });
      container.append(tabsBar);
    }
    container.append(bodyHost);
    paintSheet(0);
  }

  // ---- 安全 Markdown 渲染（纯 DOM API，绝无 innerHTML/原始 HTML 执行） ------

  function safeUrl(raw) {
    var s = String(raw || "").trim();
    if (!s) return null;
    if (s.charAt(0) === "#") return s;
    try {
      var u = new URL(s, location.origin);
      if (u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:") return s;
    } catch (e) {}
    return null;
  }

  function appendInlineMd(parent, text) {
    var src = String(text || "");
    var re = /`([^`]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)/g;
    var last = 0;
    var match;
    while ((match = re.exec(src)) !== null) {
      if (match.index > last) parent.append(document.createTextNode(src.slice(last, match.index)));
      if (match[1] != null) {
        parent.append(el("code", "", match[1]));
      } else if (match[2] != null) {
        var strong = document.createElement("strong");
        appendInlineMd(strong, match[2]);
        parent.append(strong);
      } else if (match[3] != null) {
        var del = document.createElement("del");
        appendInlineMd(del, match[3]);
        parent.append(del);
      } else if (match[4] != null) {
        var em = document.createElement("em");
        appendInlineMd(em, match[4]);
        parent.append(em);
      } else if (match[5] != null) {
        // 不自动拉取外链图片，改安全文字提示或链接
        var imgHref = safeUrl(match[6]);
        if (imgHref) {
          var imgLink = el("a", "", "图片：" + (match[5] || "查看"));
          imgLink.href = imgHref;
          imgLink.target = "_blank";
          imgLink.rel = "noopener noreferrer";
          parent.append(imgLink);
        } else {
          parent.append(document.createTextNode(match[0]));
        }
      } else if (match[7] != null) {
        var href = safeUrl(match[8]);
        if (href) {
          var a = el("a", "", match[7]);
          a.href = href;
          if (href.charAt(0) !== "#") {
            a.target = "_blank";
            a.rel = "noopener noreferrer";
          }
          parent.append(a);
        } else {
          parent.append(document.createTextNode(match[7]));
        }
      }
      last = re.lastIndex;
    }
    if (last < src.length) parent.append(document.createTextNode(src.slice(last)));
  }

  function splitMdTableRow(line) {
    var trimmed = line.trim();
    if (trimmed.charAt(0) === "|") trimmed = trimmed.slice(1);
    if (trimmed.charAt(trimmed.length - 1) === "|") trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map(function (cell) { return cell.trim(); });
  }

  function isMdTableSep(line) {
    return /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line) ||
      /^\s*\|?\s*:?-{3,}:?\s*\|?\s*$/.test(line) && line.indexOf("|") >= 0;
  }

  function renderMarkdown(container, text) {
    container.innerHTML = "";
    var lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }

      var fence = /^```([^\s`]*)\s*$/.exec(line);
      if (fence) {
        var codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        var pre = el("pre", "file-preview-code");
        pre.append(el("code", "", codeLines.join("\n")));
        container.append(pre);
        continue;
      }

      var heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        var hTag = "h" + heading[1].length;
        var hEl = document.createElement(hTag);
        appendInlineMd(hEl, heading[2]);
        container.append(hEl);
        i++;
        continue;
      }

      if (/^\s*(?:---+|===+|\*\*\*+)\s*$/.test(line)) {
        container.append(document.createElement("hr"));
        i++;
        continue;
      }

      if (line.indexOf("|") >= 0 && i + 1 < lines.length && isMdTableSep(lines[i + 1])) {
        var headers = splitMdTableRow(line);
        i += 2;
        var wrap = el("div", "file-preview-table-wrap");
        var table = el("table", "file-preview-table");
        var thead = document.createElement("thead");
        var headTr = document.createElement("tr");
        headers.forEach(function (h) {
          var th = document.createElement("th");
          appendInlineMd(th, h);
          headTr.append(th);
        });
        thead.append(headTr);
        table.append(thead);
        var tbody = document.createElement("tbody");
        while (i < lines.length && lines[i].trim() && lines[i].indexOf("|") >= 0) {
          var cells = splitMdTableRow(lines[i]);
          var tr = document.createElement("tr");
          for (var c = 0; c < headers.length; c++) {
            var td = document.createElement("td");
            appendInlineMd(td, cells[c] != null ? cells[c] : "");
            tr.append(td);
          }
          tbody.append(tr);
          i++;
        }
        table.append(tbody);
        wrap.append(table);
        container.append(wrap);
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        var bqLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          bqLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        var bq = document.createElement("blockquote");
        renderMarkdown(bq, bqLines.join("\n"));
        container.append(bq);
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        var ul = document.createElement("ul");
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          var li = document.createElement("li");
          appendInlineMd(li, lines[i].replace(/^\s*[-*+]\s+/, ""));
          ul.append(li);
          i++;
        }
        container.append(ul);
        continue;
      }

      if (/^\s*\d+\.\s+/.test(line)) {
        var ol = document.createElement("ol");
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          var oli = document.createElement("li");
          appendInlineMd(oli, lines[i].replace(/^\s*\d+\.\s+/, ""));
          ol.append(oli);
          i++;
        }
        container.append(ol);
        continue;
      }

      var paraLines = [];
      while (i < lines.length && lines[i].trim() &&
        !/^(?:```|#{1,6}\s|\s*>\s?|\s*[-*+]\s+|\s*\d+\.\s+)/.test(lines[i]) &&
        !(lines[i].indexOf("|") >= 0 && i + 1 < lines.length && isMdTableSep(lines[i + 1]))) {
        paraLines.push(lines[i]);
        i++;
      }
      var p = document.createElement("p");
      paraLines.forEach(function (pl, idx) {
        if (idx > 0) p.append(document.createElement("br"));
        appendInlineMd(p, pl);
      });
      container.append(p);
    }
  }

  // ---- 统一内嵌渲染入口 ---------------------------------------------------

  function renderUnsupported(container, file, message) {
    container.innerHTML = "";
    var C = window.HiveCommon;
    var sub = [fmtSize(file && file.size), kindLabel(file)].join(" · ");
    if (C && typeof C.emptyState === "function") {
      container.innerHTML = C.emptyState(message || unsupportedReason(file), sub);
    } else {
      container.append(el("p", "subtle", (message || unsupportedReason(file)) + " · " + sub));
    }
  }

  function renderInline(container, file, previewUrl, downloadUrl, opts) {
    opts = opts || {};
    var kind = previewKind(file);
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    container.innerHTML = "";

    if (kind === "other") {
      renderUnsupported(container, file, unsupportedReason(file));
      return { abort: function () {} };
    }

    if (kind === "image") {
      var img = document.createElement("img");
      img.className = "file-preview-img";
      img.alt = (file && file.name) || "";
      img.src = previewUrl;
      img.addEventListener("error", function () {
        renderUnsupported(container, file, "图片预览失败，可下载查看");
      });
      container.append(img);
      return { abort: function () {} };
    }

    if (kind === "pdf") {
      var frame = document.createElement("iframe");
      frame.className = "file-preview-frame";
      frame.src = previewUrl;
      frame.title = (file && file.name) || "PDF 预览";
      container.append(frame);
      if (!opts.hidePdfOpenLink) {
        var bar = el("div", "file-preview-toolbar file-preview-toolbar--end");
        var openLink = el("a", "button secondary small", "新标签页打开");
        openLink.href = previewUrl;
        openLink.target = "_blank";
        openLink.rel = "noopener noreferrer";
        bar.append(openLink);
        container.append(bar);
      }
      return { abort: function () {} };
    }

    if (kind === "audio") {
      var audio = document.createElement("audio");
      audio.className = "file-preview-audio";
      audio.controls = true;
      audio.preload = "metadata";
      audio.src = previewUrl;
      audio.addEventListener("error", function () {
        renderUnsupported(container, file, "音频预览失败，可下载查看");
      });
      container.append(audio);
      return { abort: function () {} };
    }

    if (kind === "video") {
      var video = document.createElement("video");
      video.className = "file-preview-video";
      video.controls = true;
      video.preload = "metadata";
      video.src = previewUrl;
      video.addEventListener("error", function () {
        renderUnsupported(container, file, "视频预览失败，可下载查看");
      });
      container.append(video);
      return { abort: function () {} };
    }

    if (kind === "xlsx" && file && file.size > MAX_XLSX_BYTES) {
      renderUnsupported(container, file, "表格超过 15 MB，暂不在线解析，请下载查看");
      return { abort: function () {} };
    }

    container.append(el("p", "subtle file-preview-loading", "正在读取文件…"));

    var fetchOpts = {
      credentials: "same-origin",
      signal: controller ? controller.signal : undefined,
      headers: { accept: kind === "xlsx" ? XLSX_MIME + ", application/octet-stream, */*" : "text/plain, text/markdown, text/csv, */*" },
    };

    fetch(previewUrl, fetchOpts)
      .then(async function (res) {
        if (!res.ok) throw new Error(res.status === 404 ? "文件不存在或已过期" : "读取失败，请稍后重试或下载查看");
        if (isAttachmentResponse(res)) {
          renderUnsupported(container, file, unsupportedReason(file));
          return;
        }
        if (kind === "xlsx") {
          var xRes = await readResponseLimited(res, MAX_XLSX_BYTES + 1, controller && controller.signal);
          if (xRes.truncated || xRes.bytes.byteLength > MAX_XLSX_BYTES) {
            renderUnsupported(container, file, "表格超过 15 MB，暂不在线解析，请下载查看");
            return;
          }
          var sheets = await parseXlsxBuffer(xRes.bytes);
          renderTablePreview(container, sheets, {});
          return;
        }

        var tRes = await readResponseLimited(res, MAX_TEXT_BYTES, controller && controller.signal);
        var rawText = decodeUtf8(tRes.bytes);
        var charTruncated = rawText.length > MAX_TEXT_CHARS;
        var text = charTruncated ? rawText.slice(0, MAX_TEXT_CHARS) : rawText;
        var truncated = tRes.truncated || charTruncated;

        if (kind === "csv") {
          var delimiter = fileExt(file && file.name) === "tsv" || baseMime(file && file.content_type) === "text/tab-separated-values" ? "\t" : ",";
          var csvSheets = parseDelimited(text, delimiter);
          renderTablePreview(container, csvSheets, { streamTruncated: truncated });
          return;
        }

        container.innerHTML = "";
        if (kind === "markdown") {
          var mode = "rendered";
          var toolbar = el("div", "file-preview-toolbar");
          var toggleGroup = el("div", "file-preview-mode-group");
          var btnRender = el("button", "button secondary small is-active", "排版");
          btnRender.type = "button";
          btnRender.setAttribute("aria-pressed", "true");
          var btnSource = el("button", "button secondary small", "源码");
          btnSource.type = "button";
          btnSource.setAttribute("aria-pressed", "false");
          toggleGroup.append(btnRender, btnSource);
          toolbar.append(toggleGroup);
          container.append(toolbar);
          if (truncated) {
            container.append(renderNotice("文件较大，已预览前部内容（最多 " + Math.round(MAX_TEXT_BYTES / 1024) + " KB），完整内容请下载查看"));
          }
          var mdHost = el("div", "file-preview-md");
          var srcHost = el("pre", "file-preview-text");
          srcHost.setAttribute("data-preview-text", "");
          srcHost.textContent = text;
          srcHost.hidden = true;
          renderMarkdown(mdHost, text);

          function setMode(next) {
            mode = next;
            var isRendered = mode === "rendered";
            mdHost.hidden = !isRendered;
            srcHost.hidden = isRendered;
            btnRender.classList.toggle("is-active", isRendered);
            btnRender.setAttribute("aria-pressed", String(isRendered));
            btnSource.classList.toggle("is-active", !isRendered);
            btnSource.setAttribute("aria-pressed", String(!isRendered));
          }
          btnRender.addEventListener("click", function () { setMode("rendered"); });
          btnSource.addEventListener("click", function () { setMode("source"); });
          container.append(mdHost, srcHost);
          return;
        }

        if (truncated) {
          container.append(renderNotice("文件较大，已预览前部内容（最多 " + Math.round(MAX_TEXT_BYTES / 1024) + " KB），完整内容请下载查看"));
        }
        var pre = el("pre", "file-preview-text");
        pre.setAttribute("data-preview-text", "");
        pre.textContent = text;
        container.append(pre);
      })
      .catch(function (err) {
        if (err && err.name === "AbortError") return;
        container.innerHTML = "";
        container.append(renderNotice((err && err.message) || "预览读取失败，可下载查看"));
      });

    return {
      abort: function () {
        if (controller) controller.abort();
      },
    };
  }

  // ---- 管理员弹窗预览 -----------------------------------------------------

  function openFile(file, opts) {
    if (!file) return;
    opts = opts || {};
    var C = window.HiveCommon;
    var kind = previewKind(file);
    var id = encodeURIComponent(file.id);
    var previewUrl = opts.previewUrl || ("/api/storage/files/" + id + "/preview");
    var downloadUrl = opts.downloadUrl || ("/api/storage/files/" + id + "/download");
    var activeTask = null;
    var size = (kind === "xlsx" || kind === "csv" || kind === "pdf" || kind === "markdown") ? "lg" : "md";

    var extraAction = kind === "pdf"
      ? '<a class="button secondary" href="' + esc(previewUrl) + '" target="_blank" rel="noopener noreferrer">新标签页打开</a>'
      : "";
    var ctrl = C.openManageDialog({
      size: size,
      title: file.name,
      bodyHtml:
        '<div class="file-preview">' +
        '<div class="file-preview-meta subtle">' + esc(kindLabel(file) + " · " + fmtSize(file.size)) + "</div>" +
        '<div class="file-preview-body" data-preview-body></div>' +
        '<div class="collect-dialog-actions">' +
        extraAction +
        '<a class="button" href="' + esc(downloadUrl) + '">下载文件</a>' +
        "</div></div>",
      onClose: function () {
        if (activeTask && typeof activeTask.abort === "function") activeTask.abort();
      },
    });
    var host = ctrl.dialog.querySelector("[data-preview-body]");
    if (host) activeTask = renderInline(host, file, previewUrl, downloadUrl, Object.assign({}, opts, { hidePdfOpenLink: true }));
    return ctrl;
  }

  // ---- 共享文件行渲染与点击委托 -------------------------------------------

  function renderFileRow(file, opts) {
    opts = opts || {};
    var mode = opts.mode === "share" ? "share" : "storage";
    var idEsc = esc(file.id);
    var idUrl = encodeURIComponent(file.id);
    var canPreview = isPreviewable(file);
    var typeTag = '<span class="file-type-badge' + (canPreview ? " is-previewable" : "") + '">' + esc(kindLabel(file)) + "</span>";
    var meta = [];
    if (mode === "share") {
      meta.push(fmtSize(file.size));
      meta.push("分享至 " + fmtTime(file.share_expires_at));
    } else {
      meta.push(fmtSize(file.size));
      meta.push(fmtTime(file.created_at));
      if (file.category === "collect") {
        if (file.collect_title) meta.push("来自收集「" + file.collect_title + "」");
        if (file.uploader_name) meta.push("上传者 " + file.uploader_name);
        if (file.uploader_note) meta.push("备注：" + file.uploader_note);
      }
      if (file.expires_at) meta.push("过期 " + fmtTime(file.expires_at));
      if (file.shared) meta.push("已分享至 " + fmtTime(file.share_expires_at));
    }
    var catTag = mode === "storage" && opts.catLabel
      ? ' <span class="file-tag">' + esc(opts.catLabel) + "</span>"
      : "";
    var manageKey = (mode === "share" ? "storage-share:" : "storage-file:") + idEsc;
    var rowAttr = mode === "share" ? 'data-share-id="' + idEsc + '"' : 'data-id="' + idEsc + '"';
    var actAttr = mode === "share" ? "data-share-act" : "data-act";
    var ariaLabel = (canPreview ? "预览：" : "查看：") + (file.name || "");
    var actions =
      '<button type="button" class="button secondary small icon-action" ' + actAttr + '="preview" title="' + (canPreview ? "预览" : "查看详情") + '" aria-label="' + (canPreview ? "预览" : "查看详情") + '"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-eye"/></svg></button>' +
      '<a class="button secondary small icon-action" href="/api/storage/files/' + esc(idUrl) + '/download" title="下载" aria-label="下载"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-download"/></svg></a>';
    if (mode === "share") {
      actions += '<button type="button" class="button secondary small" data-share-act="unshare">撤销分享</button>';
    } else {
      actions += '<button type="button" class="button secondary small icon-action" data-act="share" title="分享" aria-label="分享"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-share"/></svg></button>';
      if (file.shared) actions += '<button type="button" class="button secondary small" data-act="unshare">撤销分享</button>';
      actions += '<button type="button" class="button secondary small icon-action" data-act="delete" title="删除" aria-label="删除"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-trash"/></svg></button>';
    }

    return '<div class="storage-row" ' + rowAttr + ' data-preview-row="' + idEsc + '">' +
      '<div class="storage-file" data-manage="' + manageKey + '" tabindex="0" role="button" aria-haspopup="dialog" aria-label="' + esc(ariaLabel) + '">' +
      '<span class="storage-name">' + typeTag + ' <span class="storage-name-text">' + esc(file.name) + "</span>" + catTag + "</span>" +
      '<span class="subtle">' + esc(meta.join(" · ")) + "</span></div>" +
      '<div class="storage-row-actions">' + actions + "</div></div>";
  }

  function bindFileList(rootEl, getFileById, onAction) {
    if (!rootEl || rootEl.dataset.previewBound === "1") return;
    rootEl.dataset.previewBound = "1";
    rootEl.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var previewBtn = target.closest('[data-act="preview"], [data-share-act="preview"], [data-preview-btn]');
      if (previewBtn && rootEl.contains(previewBtn)) {
        var btnRow = previewBtn.closest("[data-preview-row]");
        var btnFile = btnRow && getFileById(btnRow.getAttribute("data-preview-row"));
        if (btnFile) openFile(btnFile);
        return;
      }
      var actBtn = target.closest("[data-act], [data-share-act]");
      if (actBtn && rootEl.contains(actBtn) && typeof onAction === "function") {
        var actRow = actBtn.closest("[data-preview-row]");
        var actId = actRow ? actRow.getAttribute("data-preview-row") : "";
        var actName = actBtn.getAttribute("data-act") || actBtn.getAttribute("data-share-act");
        if (actId && actName) onAction(actName, getFileById(actId), actId);
        return;
      }
      var row = target.closest("[data-preview-row]");
      if (!row || !rootEl.contains(row)) return;
      if (target.closest(INTERACTIVE_SEL)) return;
      var file = getFileById(row.getAttribute("data-preview-row"));
      if (file) openFile(file);
    });
  }

  window.OpenMosPreview = {
    previewKind: previewKind,
    isPreviewable: isPreviewable,
    kindLabel: kindLabel,
    fileExt: fileExt,
    parseXlsxBuffer: parseXlsxBuffer,
    parseDelimited: parseDelimited,
    renderMarkdown: renderMarkdown,
    renderTablePreview: renderTablePreview,
    renderInline: renderInline,
    openFile: openFile,
    renderFileRow: renderFileRow,
    bindFileList: bindFileList,
    MAX_TABLE_ROWS: MAX_TABLE_ROWS,
    MAX_TABLE_COLS: MAX_TABLE_COLS,
    MAX_XLSX_BYTES: MAX_XLSX_BYTES,
    MAX_TEXT_BYTES: MAX_TEXT_BYTES,
  };
})();
