#!/usr/bin/env node
// 全站布局验收 harness。
//
// 做的事：起一个本地静态服务伺服 public/，用真实感的 mock 种子数据接管
// /api/*（不碰后端、不连生产），再用系统 chromium 按 1280 / 768 / 390
// （可选 1024 / 480）与浅色 / 暗色逐页真渲染截图，并在页面内跑几何断言：
// 横向溢出、溢出的元素、同排卡片等高、按钮文字不换行溢出、下拉开向与勾选
// 位置。结果写成 问题清单 JSON + 截图目录。
//
// ---- 用法 --------------------------------------------------------------
//
// 依赖只有 playwright-core，且不进仓库（仓库仍然没有 package.json）：
//
//   npm i --prefix /tmp/layout-harness playwright-core   # 一次性
//   node scripts/layout-harness.mjs --core /tmp/layout-harness/node_modules/playwright-core
//
// 或者复用已有的全局安装：
//
//   node scripts/layout-harness.mjs                 # 自动找 PLAYWRIGHT_CORE / /tmp/playwright-core / /tmp/pw
//   PLAYWRIGHT_CORE=/path/to/playwright-core node scripts/layout-harness.mjs
//
// 常用参数（都有默认值）：
//   --out <dir>        截图与 JSON 输出目录，默认 /tmp/layout-shots（不进仓库）
//   --widths 1280,768,390,1024,480   默认 1280,768,390
//   --themes light,dark              默认 light,dark
//   --pages overview,login,...       默认全部（见 PAGES）
//   --chromium <path>  浏览器，默认 /usr/bin/chromium
//   --port <n>         静态服务端口，默认 0（随机）
//   --only-assert      不截图，只跑断言（CI 用，快）
//   --keep-open        结束时打印服务地址并等待（手工排查用）
//
// 端口是随机的，所以可以并行跑多份；输出目录互相独立即可。
//
// ---- 页面清单 ----------------------------------------------------------
//
// 每个页面一条，含路径与要覆盖的页签/子层。mock 形状照各页脚本真实读取
// 的字段拼（agents.js、machines.js、shared-info.js、mcp-skills.js、
// agenda/*.js、vault.js、settings.js、index.js、shell.js、common.js），
// 种子数据里有超长中英混排名称、无空格长串、≥8 条的多条目、空状态与
// 长令牌。改页面字段时请顺手改这里，否则断言会跑在空数据上。
//
// 体积与时间：全套 11 页 × 3 档 × 2 主题 = 66 张图，本机约 2–4 分钟。

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const PUBLIC_DIR = join(ROOT, "public");

// ---- 参数 --------------------------------------------------------------

function parseArgs(argv) {
  const out = { widths: [1280, 768, 390], themes: ["light", "dark"] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--out") out.out = next();
    else if (arg === "--widths") out.widths = next().split(",").map(Number).filter((n) => n > 0);
    else if (arg === "--themes") out.themes = next().split(",").filter((t) => t === "light" || t === "dark");
    else if (arg === "--pages") out.pages = next().split(",").filter(Boolean);
    else if (arg === "--chromium") out.chromium = next();
    else if (arg === "--core") out.core = next();
    else if (arg === "--port") out.port = Number(next());
    else if (arg === "--only-assert") out.onlyAssert = true;
    else if (arg === "--keep-open") out.keepOpen = true;
    else if (arg === "--probe") out.probe = next();
    else if (arg === "-h" || arg === "--help") out.help = true;
    else throw new Error(`未知参数 ${arg}`);
  }
  // 默认写到 /tmp：截图体积大且是验收产物，不该落在工作区里被误提交
  out.out = resolve(out.out || join(tmpdir(), "layout-shots"));
  out.chromium = out.chromium || process.env.CHROMIUM_PATH || "/usr/bin/chromium";
  return out;
}

// ---- 种子数据 ----------------------------------------------------------
// 时间基于固定基准，保证多次运行截图可比。

const NOW = Date.UTC(2026, 11, 24, 10, 30, 0);
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const LONG_ZH =
  "把跨区域同步失败的重试策略、幂等键与审计日志三件事一次拆清楚，并保证每个 Agent 在断网八小时后仍能按顺序回放，不做任何静默丢弃";
const LONG_NOSPACE = "precheck-rollback-verification-only-without-any-retry-budget-2026-12-24";
const LONG_TOKEN = "hvm_agt_9f2c4d7e8a6b1c3d5e7f9012a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6";
const LONG_URL =
  "https://mcp.internal.openmos.example-corp-with-a-very-long-hostname.internal/mcp/v1/registry/stream?token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhZ2VuX29yY2giLCJzY29wZSI6InJlYWQgd3JpdGUifQ";
const LONG_EMAIL = "administrator-with-a-very-long-name@regular-expression-build-pipeline.example.technology";
const LONG_DOMAIN = "very-long-subdomain-chain-proxy-gateway-edge-compute.internal.example.technology";

function iso(ms) {
  return new Date(ms).toISOString();
}

function agentRow(i, overrides) {
  const base = {
    id: "agt_orchestrator_primary_" + i,
    name: "编排 Agent · 北美西部集群 · 第 " + i + " 号副本",
    status: "active",
    permissions: {
      mcp: { read: true, write: true },
      skills: { read: true, write: false },
      shared_info: { read: true, write: true },
      agenda: { read: true, write: false },
      vault: { read: false, write: false },
      machines: { read: true, write: false },
      advanced: {},
    },
    last_seen_at: NOW - i * 37 * MIN,
    call_count: 1024 * i + 7,
    pinned_at: i === 1 ? NOW - DAY : null,
    group_id: i % 3 === 0 ? "grp_agents_research" : null,
    avatar_icon: null,
    avatar_url: null,
    has_custom_avatar: false,
  };
  return { ...base, ...overrides };
}

const SEED = {
  "/api/collect/layout-fixture": () => ({
    ok: true,
    collection: { title: "测试文件收集", allowed_label: "文档", max_file_bytes: 10485760 },
  }),
  "/api/password-managers": () => ({
    ok: true,
    vault_ready: true,
    connections: [
      { id: "local-connect", name: "共享 1Password 连接", provider: "1password", host: LONG_DOMAIN, status: "connected", last_check_at: NOW - HOUR },
      { id: "local-bitwarden", name: "Bitwarden 测试保险库", provider: "bitwarden", host: "vault.example.test", status: "disconnected" },
    ],
  }),
  "/api/auth/me": () => ({
    ok: true,
    username: "exampleuser",
    avatar_color: "avatar-2",
    avatar_icon: "star",
    has_custom_avatar: false,
  }),
  "/api/version": () => ({ ok: true, build: "dev" }),
  "/api/storage": () => ({
    ok: true, used_bytes: 734003200, quota_bytes: 10737418240,
    files: [
      { id: "a".repeat(24), name: "openmos-backup-20261227.zip", category: "backup", size: 52428800, content_type: "application/zip", source: "backup", created_at: NOW - 2 * HOUR, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
      { id: "b".repeat(24), name: "作业终版-小明.pdf", category: "collect", size: 2097152, content_type: "application/pdf", source: "collect", created_at: NOW - 30 * MIN, expires_at: null, shared: false, share_expires_at: null, collect_id: "c".repeat(24), collect_title: "交作业", uploader_name: "小明", uploader_note: "终版" },
      { id: "d".repeat(24), name: "report.md", category: "artifact", size: 8192, content_type: "text/markdown", source: "upload", created_at: NOW - DAY, expires_at: null, shared: true, share_expires_at: NOW + 6 * DAY, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
      { id: "2".repeat(24), name: "config-backup.json", category: "attachment", size: 4096, content_type: "application/json", source: "upload", created_at: NOW - 3 * HOUR, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
      { id: "3".repeat(24), name: "临时分享.zip", category: "share", size: 1048576, content_type: "application/zip", source: "upload", created_at: NOW - 5 * HOUR, expires_at: NOW + 2 * DAY, shared: true, share_expires_at: NOW + 2 * DAY, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
    ],
  }),
  "/api/storage/usage": () => ({ ok: true, used_bytes: 734003200, quota_bytes: 10737418240 }),
  "/api/storage/collections": () => ({
    ok: true,
    collections: [
      { id: "c".repeat(24), title: "交作业", description: "传 PDF 或图片", enabled: true, has_password: true, expires_at: NOW + 6 * DAY, max_file_bytes: 15728640, max_total_bytes: 104857600, max_files: 50, file_count: 3, total_bytes: 6291456, burn_after_upload: true, burned_at: null, created_at: NOW - DAY, updated_at: NOW - DAY, url: "https://mos.example/c/abcdefghijklmnopqrstuvwxyz0123456789ABCD" },
      { id: "e".repeat(24), title: "收证件照", description: "", enabled: true, has_password: false, expires_at: null, max_file_bytes: 5242880, max_total_bytes: null, max_files: null, file_count: 2, total_bytes: 2097152, burn_after_upload: true, burned_at: NOW - HOUR, created_at: NOW - 2 * DAY, updated_at: NOW - HOUR, url: null },
    ],
  }),
  "/api/notifications": () => ({
    ok: true, unread: 2,
    notifications: [
      { id: "f".repeat(24), event_type: "collect.upload", title: "文件收集「交作业」收到新文件", body: "作业终版-小明.pdf · 2.0 MB · 上传者 小明", link: "/storage#collect-" + "c".repeat(24), created_at: NOW - 30 * MIN, read_at: null, source: "存储空间", event_label: "文件收集上传成功" },
      { id: "9".repeat(24), event_type: "onpush.inbound", title: "OnPush 推送测试", body: "经入站 webhook 进通知中心", link: null, created_at: NOW - 20 * MIN, read_at: null, source: "OnPush", event_label: "OnPush 推送" },
      { id: "1".repeat(24), event_type: "collect.upload", title: "文件收集「交作业」收到新文件", body: "草稿.docx · 128 KB", link: "/storage#collect-" + "c".repeat(24), created_at: NOW - 3 * HOUR, read_at: NOW - 2 * HOUR, source: "存储空间", event_label: "文件收集上传成功" },
    ],
    events: [
      { key: "onpush.inbound", label: "OnPush 推送", source: "OnPush", description: "OnPush 经入站 webhook 推到 OpenMos 的通知", enabled: true, channel_onpush: true },
      { key: "collect.upload", label: "文件收集上传成功", source: "存储空间", description: "有人通过收集链接上传文件时通知管理员", enabled: true, channel_onpush: true }],
    onpush: { base_url: "https://push.outtw.com", api_key: "harness-key", channel_ids: ["ch-cmcc"], updated_at: NOW - DAY },
    inbound: { configured: true, enabled: true, secret: "harness-inbound-secret-0123456789abcdef", url: "https://mos.example/api/notifications/inbound", last_received_at: NOW - 20 * MIN, updated_at: NOW - DAY },
  }),
  "/api/notifications/unread": () => ({ ok: true, unread: 2 }),
  "/api/ai/assistant-state": () => ({ ok: true, visible: true, enabled: true }),
  "/api/ai/config": () => ({ ok: true, config: { enabled: true, assistant_visible: true, assistant_prompt: "", default_prompt: "你是 OpenMos 面板的 AI 助手（harness 示例提示词）", source: "workers", model: "@cf/test/model", base_url: "", api_key: "", temperature: 0.7, max_tokens: 2048, daily_token_limit: 200000, workers_ai_available: true } }),
  "/api/ai/usage": () => ({ ok: true, usage: [{ day: "2026-12-27", purpose: "assistant", calls: 3, prompt_tokens: 1200, completion_tokens: 800 }] }),
  "/api/notifications/onpush/channels": () => ({
    ok: true,
    channels: [
      { id: "ch-cmcc", name: "CMCC", type: "cmcc", status: "active" },
      { id: "ch-qq", name: "QQ", type: "qq", status: "active" },
      { id: "ch-bark", name: "Bark", type: "bark", status: "inactive" },
    ],
    channel_ids: ["ch-cmcc"],
  }),

  "/api/sidebar/widgets": () => ({
    ok: true,
    widgets: { pages: [["pulse", null, null, null], ["mcp", "calls", "agents", "shared_info"]] },
    values: { mcp: 12, calls: 128456, agents: 8, shared_info: 24, machines: 9, vault: 17, todos: 12, events7d: 19 },
    pulse: (() => {
      const counts = [12, 30, 8, 44, 26, 58, 37];
      const days = counts.map((total, d) => {
        const date = new Date(NOW - (6 - d) * DAY);
        return { date: date.toISOString().slice(0, 10), weekday: date.getUTCDay(), total };
      });
      return { days, total: counts.reduce((a, b) => a + b, 0), max: Math.max(...counts) };
    })(),
  }),
  "/api/sidebar/agents": () => ({
    ok: true,
    agents: [1, 2].map((i) =>
      agentRow(i, {
        name: ["编排 主控 · 北美西部", "研究 · 长时任务队列"][i - 1],
        pinned: true,
        status: "active",
      }),
    ),
  }),
  "/api/overview": () => ({
    ok: true,
    stats: {
      agents: { total: 8, active: 6, disabled: 2 },
      mcp_servers: { total: 12, active: 10, disabled: 2 },
      machines: { total: 9, by_kind: { server: 4, cloud: 3, worker: 2 } },
      tasks: { total: 37, open: 12, done: 25 },
      shared_info: 24,
      calendars: { total: 5, events_next_7d: 19 },
      vault_entries: 17,
    },
    activity: Array.from({ length: 10 }, (_, i) => ({
      at: NOW - i * 43 * MIN,
      actor: ["编排 Agent", "研究 Agent", "值守 Agent", LONG_NOSPACE][i % 4],
      text:
        i % 3 === 0
          ? "同步了 " + LONG_ZH.slice(0, 42) + " 的共享信息条目"
          : i % 3 === 1
            ? "完成一次 MCP 注册表探活，刷新 6 个工具快照"
            : "把备份目标从 GitHub 仓库切到 WebDAV 网盘，并重新校验凭据",
    })),
    alerts: [
      { kind: "calendar_sync", at: NOW - 3 * HOUR, text: "日历同步连续失败 3 次：" + LONG_DOMAIN },
      { kind: "backup_failed", at: NOW - 9 * HOUR, text: "备份失败，仓库返回 409 Conflict，路径 /data/snapshots/" + LONG_NOSPACE },
      { kind: "task_overdue", at: NOW - 2 * DAY, text: "有 3 个待办已逾期超过 48 小时" },
      { kind: "backup_never", at: NOW - 5 * DAY, text: "还没有成功跑过一次自动备份" },
      { kind: "registry_probe_failed", at: NOW - 6 * HOUR, text: "MCP 注册表探活失败：" + LONG_URL },
      { kind: "agent_disabled", at: NOW - 20 * HOUR, text: "有 2 个 Agent 已停用超过 7 天，建议清理" },
    ],
  }),
  "/api/records": (url) => {
    const limit = Number(url.searchParams.get("limit") || 50);
    const rows = Array.from({ length: 26 }, (_, i) => ({
      at: NOW - i * 27 * MIN,
      module: ["mcp", "shared_info", "machines"][i % 3],
      module_label: ["工具与技能", "共享信息", "云计算资源"][i % 3],
      actor: ["编排 Agent", "研究 Agent", "值守 Agent", LONG_NOSPACE][i % 4],
      text:
        i % 2 === 0
          ? "调用了 search_events 并取回 24 条结果，耗时 412 毫秒"
          : "写入了共享信息条目「" + LONG_ZH.slice(0, 30) + "…」",
    }));
    return { ok: true, total: 1284, records: rows.slice(0, limit), has_more: limit < 1284 };
  },
  "/api/oplog": (url) => {
    const limit = Number(url.searchParams.get("limit") || 50);
    const rows = Array.from({ length: 24 }, (_, i) => ({
      at: NOW - i * 51 * MIN,
      board: ["agents", "mcp-skills", "machines", "shared-info", "agenda", "vault", "settings", "groups"][i % 8],
      module: ["Agents", "工具与技能", "云计算资源", "共享信息库", "日程与待办", "保险库", "设置", "分组"][i % 8],
      action: ["创建", "更新", "删除", "轮换", "导出"][i % 5],
      text:
        i % 3 === 0
          ? "「" + LONG_NOSPACE + "」的权限从只读改为读写"
          : i % 3 === 1
            ? "重建了分组顺序，共 7 个分组"
            : "导出了共享信息库，共 32 个文件，用时 4.8 秒",
    }));
    return { ok: true, total: 932, entries: rows.slice(0, limit), has_more: limit < 932 };
  },
  "/api/agents": () => ({
    ok: true,
    agents: Array.from({ length: 9 }, (_, i) =>
      agentRow(i + 1, {
        name: [
          "编排 主控 · 北美西部",
          "研究 · 长时任务队列",
          "值守 · " + LONG_NOSPACE,
          "档案 · 冷存储同步",
          "巡检 · 边缘节点",
          "回归 · 全量重放",
          "网关 · 出口代理",
          "共享信息",
          LONG_EMAIL,
        ][i],
        status: ["active", "active", "paused", "active", "active", "paused", "active", "active", "active"][i],
      }),
    ),
  }),
  "/api/groups": (url) => {
    const scope = url.searchParams.get("scope") || "";
    const base = [
      { id: "grp_agents_research", name: "研究与长周期任务" },
      { id: "grp_agents_edge", name: "边缘与出口" },
      { id: "grp_agents_archive", name: "档案与冷存储 " + LONG_ZH.slice(0, 12) },
      { id: "grp_agents_empty", name: "还没有成员的分组" },
    ];
    const map = {
      agent: base,
      machines: [{ id: "grp_machines_cn", name: "国内节点" }, { id: "grp_machines_os", name: "海外节点" }],
      mcp: [{ id: "grp_mcp_official", name: "官方注册表" }],
      skills: [{ id: "grp_skills_official", name: "技能分组" }],
      api: [{ id: "grp_api_official", name: "接口分组" }],
    };
    const list = map[scope] || base;
    return { ok: true, groups: list.map((g) => ({ ...g, member_count: scope === "mcp" ? 4 : 3 })) };
  },
  "/api/machines": () => ({
    ok: true,
    machines: [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: "mach_srv_" + i,
        kind: "server",
        name: ["上海-01", "新加坡-02", "法兰克福-03", "俄勒冈-04"][i],
        note: ["主控节点 · " + LONG_ZH.slice(0, 16), "备份节点", LONG_NOSPACE, "边缘探针"][i],
        hostname: ["openmos-sh-01.internal", "openmos-sg-02.internal", LONG_DOMAIN, "openmos-us-04.internal"][i],
        ip: ["10.16.32." + (11 + i), "10.24.8." + (21 + i), "172.16.4." + (31 + i), "10.8.0." + (41 + i)][i],
        status: ["running", "running", "paused", "error"][i],
        os: ["Debian 12", "Ubuntu 24.04", "Alpine 3.20", "Debian 12"][i],
        spec: ["4 核 / 8 GB / 120 GB", "2 核 / 4 GB / 60 GB", "8 核 / 16 GB / 320 GB", "2 核 / 2 GB / 40 GB"][i],
        region: ["shanghai", "singapore", "frankfurt", "oregon"][i],
        ssh_port: 22,
        ssh_user: "root",
        has_ssh_secret: true,
        connection_id: null,
        group_id: i < 2 ? "grp_machines_cn" : "grp_machines_os",
        probe_at: NOW - i * 12 * MIN,
        updated_at: NOW - i * DAY,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: "mach_cloud_" + i,
        kind: "cloud",
        name: ["hk-proxy-01", "jp-relay-02", "us-west-builder-03"][i],
        note: "",
        hostname: ["hk-proxy-01", "jp-relay-02", "us-west-builder-03"][i],
        ip: "203.0.113." + (11 + i),
        status: ["running", "stopped", "running"][i],
        os: "Debian 12",
        spec: "1 核 / 1 GB / 20 GB",
        region: ["hong kong", "tokyo", "United States"][i],
        connection_id: "conn_cloud_" + (i % 2),
        group_id: "grp_machines_os",
        updated_at: NOW - i * 3 * HOUR,
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        id: "mach_worker_" + i,
        kind: "worker",
        name: ["openmos-edge", "openmos-vercel-dashboard"][i],
        platform: i === 0 ? "cloudflare" : "vercel",
        description: i === 0 ? "边缘函数与 D1 绑定" : LONG_ZH.slice(0, 28),
        status: "running",
        cf_account_id: "cf_" + LONG_NOSPACE,
        team_id: i === 1 ? "team_" + LONG_NOSPACE : null,
        has_api_token: true,
        group_id: null,
        stats: { workers: 12, requests: 184320, d1: 3, zones: 4, projects: 9, vdomains: 21, deploy: NOW - 4 * HOUR },
        updated_at: NOW - i * 6 * HOUR,
      })),
    ],
  }),
  "/api/machines/providers": () => ({
    ok: true,
    connections: [
      { id: "conn_cloud_0", name: "阿里云 · 华东", provider: "aliyun", status: "ok", account: LONG_EMAIL, updated_at: NOW - DAY },
      { id: "conn_cloud_1", name: "AWS · 俄勒冈", provider: "aws", status: "error", account: "AKIA" + LONG_NOSPACE, updated_at: NOW - 2 * DAY },
    ],
  }),
  // MiSub 代理页签（machines.html#proxy）：meta=1 与快照走同一个种子——页面先读
  // /api/misub?meta=1 判 active_id，再读 /api/misub 拿快照；缺 active_id 会落到
  // 「添加服务商」空态，订阅 / 订阅组 / 节点三类卡就不会真渲染。
  // 时间戳在这里是毫秒数：页面走 fmtLocalTime / new Date(ms)。
  "/api/misub": () => ({
    ok: true,
    active_id: "misub_1",
    connections: [
      { id: "misub_1", name: "主订阅 · " + LONG_ZH.slice(0, 10), base_url: LONG_URL, status: "ok", active: true, updated_at: NOW - 2 * HOUR },
      { id: "misub_2", name: LONG_NOSPACE, base_url: "https://misub.example.technology", status: "error", active: false, updated_at: NOW - 3 * DAY },
    ],
    config: { refresh_enabled: true, auto_interval_hours: 6 },
    vault_key_state: "on",
    sync: {
      synced_at: NOW - 25 * MIN,
      last_attempt_at: NOW - 25 * MIN,
      last_ok: true,
      last_error: "",
      auto_interval_hours: 6,
      next_manual_at: NOW + 2 * HOUR,
    },
    subscriptions: Array.from({ length: 9 }, (_, i) => ({
      id: "sub_" + i,
      name: i % 3 === 0 ? "机场订阅 · " + LONG_ZH.slice(0, 14) : i % 3 === 1 ? LONG_NOSPACE + "-" + i : "订阅 " + (i + 1) + " · 亚洲节点",
      group: ["主力", "备用", LONG_ZH.slice(0, 6)][i % 3],
      tags: [["香港", "IEPL"], ["东京"], [], ["洛杉矶", LONG_NOSPACE]][i % 4],
      node_count: 18 + i * 7,
      upload: 1024 * 1024 * (180 + i * 40),
      download: 1024 * 1024 * (1400 + i * 260),
      total: 1024 * 1024 * 1024 * 20,
      expire: Math.floor((NOW + (i + 3) * DAY) / 1000),
      last_update: NOW - i * 3 * HOUR,
      last_error: i === 2 ? "订阅地址返回 403 Forbidden，" + LONG_ZH : "",
      enabled: i !== 5,
      url: "https://misub.example.technology/api/v1/subscribe/" + LONG_NOSPACE + "-" + i + "?token=" + LONG_TOKEN.slice(0, 40),
    })),
    profiles: Array.from({ length: 7 }, (_, i) => ({
      id: "prof_" + i,
      name: i % 3 === 0 ? "订阅组 · " + LONG_ZH.slice(0, 16) : i % 3 === 1 ? LONG_NOSPACE + "-profile-" + i : "组合 " + (i + 1),
      description: i % 2 ? LONG_ZH : LONG_ZH.slice(0, 20),
      total_nodes: 24 + i * 5,
      subscription_count: 1 + (i % 4),
      manual_count: i % 3,
      enabled: i !== 4,
    })),
    manual_nodes: Array.from({ length: 26 }, (_, i) => ({
      id: "node_" + i,
      name: i % 4 === 0 ? "节点 · " + LONG_ZH.slice(0, 12) : i % 4 === 1 ? LONG_NOSPACE + "-node-" + i : "节点 " + (i + 1) + " · " + ["香港", "东京", "新加坡", "洛杉矶"][i % 4],
      code: ["hk", "jp", "sg", "us"][i % 4],
      protocol: ["ss", "vmess", "trojan", "vless"][i % 4],
      server: LONG_DOMAIN,
      port: 443,
      group: ["主力", "备用", "手工"][i % 3],
      disabled: i % 9 === 0,
      link: "vmess://" + LONG_TOKEN.slice(0, 48),
      used: 1024 * 1024 * (300 + i * 120),
      total: 1024 * 1024 * 1024,
    })),
  }),
  "/api/shared-info": () => ({
    ok: true,
    items: Array.from({ length: 5 }, (_, i) => ({
      id: "info_" + i,
      title: ["部署口径", "回滚步骤", "凭据轮换节奏", "导出限制", "日历时区约定", "会话清理", "备份目标", "长名字条目 " + LONG_ZH.slice(0, 20), "边界情况"][i],
      body: ["每周三下午安排常规发布，发布前先确认备份状态，完成后在项目群同步结果", "保留上一个稳定版本，回滚后核对登录、搜索和导出流程", "季度首周检查各服务的访问权限与凭据有效期", "每月末导出项目清单，按季度归档", "跨地区会议统一标注新加坡时间"][i],
      category: ["项目协作", "运维", "安全", "归档", "项目协作"][i],
      updated_by: ["林舟", "巡检助手", "管理员", "归档助手", "林舟"][i],
      pinned: i < 2,
      tags: [["发布", "通知"], ["回滚", "验证"], ["凭据"], ["备份"], ["日历", "时区"]][i],
      updated_at: NOW - i * 7 * HOUR,
    })),
  }),
  "/api/shared-docs": () => ({
    ok: true,
    next_cursor: null,
    items: Array.from({ length: 6 }, (_, i) => ({
      id: "doc" + i,
      title: ["部署手册", "回滚与恢复流程", "凭据轮换说明", "数据导出规范", "会议时区约定", "长标题文档 " + LONG_ZH.slice(0, 18)][i],
      excerpt: ["常规发布节奏、发布前检查与发布后核对事项汇总，包含回滚触发条件与通知顺序", "保留上一个稳定版本，回滚后逐项核对登录、搜索与导出流程是否恢复", "季度首周检查各服务访问权限与凭据有效期，过期前完成轮换并记录", "每月末导出项目清单并按季度归档，导出文件命名与校验方式见正文", "跨地区会议统一标注新加坡时间，日历邀请附带原始时区说明", "边界情况与例外处理记录"][i],
      tags: [["发布", "运维"], ["回滚"], ["凭据", "安全"], ["导出"], ["日历"], ["记录"]][i],
      starred: i === 0,
      updated_at: NOW - i * 9 * HOUR,
    })),
  }),
  "/api/repo-storage/status": () => ({ ok: true, status: "ready", repo_full_name: "chuyiyue/openmos-config", app_id: "6365861", app_slug: "openmos-config-sync", client_id: "Iv23exampleclientid", has_client_secret: true, github_login_configured: true, shared_count: 0, shared_names: [], cutover_domains: [] }),
  "/api/mcp-servers": () => ({
    ok: true,
    servers: Array.from({ length: 6 }, (_, i) => ({
      id: "mcp_" + i,
      name: ["filesystem", "calendar", "vault-bridge", LONG_NOSPACE, "tokens-ci", "notion-mirror"][i],
      title: ["本地文件系统", "日历聚合", "保险库桥接", "超长名字的服务端 " + LONG_ZH.slice(0, 14), "tokens.ci 用量", "Notion 镜像"][i],
      version: 3 - (i % 3),
      description: LONG_ZH.slice(0, 60),
      endpoint_url: i % 2 === 0 ? LONG_URL : "https://mcp.internal/" + i + "/mcp",
      transport: ["http", "sse", "stdio"][i % 3],
      auth_type: ["none", "bearer", "header"][i % 3],
      status: i === 4 ? "disabled" : "active",
      category: "general",
      group_id: i < 2 ? "grp_mcp_official" : null,
      snapshot_status: ["fresh", "none", "stale"][i % 3],
      snapshot_at: NOW - i * 4 * HOUR,
      snapshot: { tools: Array.from({ length: 4 }, (_, t) => ({ name: "tool_" + t, description: LONG_ZH.slice(0, 40) })) },
      ttl_seconds: 86400,
      tags: ["官方", i % 2 ? "只读" : "读写"],
    })),
  }),
  "/api/mcp-audit": () => ({
    ok: true,
    audit: Array.from({ length: 5 }, (_, i) => ({
      server_id: "mcp_" + (i % 3),
      agent_name: "编排 Agent",
      created_at: NOW - i * 3 * HOUR,
    })),
  }),
  "/api/extras/skills": () => ({
    ok: true,
    skills: Array.from({ length: 5 }, (_, i) => ({
      id: "skill_" + i,
      name: ["openmos-对接", "wrangler-deploy", "vault-read", LONG_NOSPACE, "calendar-write"][i],
      version: i === 0 ? "20270101-1" : "1." + i + ".0",
      source: i === 0 ? "auto" : ["官方注册表", "自建", "官方注册表"][i % 3],
      trigger: i === 0 ? "每次接入 OpenMos、涉及删除或权限变更前必读" : i === 1 ? "部署 Worker 前必读" : "",
      used_by: ["编排、研究、值守", LONG_NOSPACE, "网关"][i % 3],
      status: i === 2 ? "disabled" : "enabled",
      group_id: i < 2 ? "grp_skills_official" : null,
      description: LONG_ZH.slice(0, 48),
      content: LONG_ZH,
    })),
  }),
  "/api/extras/apis": () => ({
    ok: true,
    apis: Array.from({ length: 5 }, (_, i) => ({
      id: "api_" + i,
      name: ["tokens.ci", "cloudmail", "repo-storage", LONG_NOSPACE, "metrics"][i],
      base_url: i === 3 ? LONG_URL : "https://api" + i + ".internal/v1",
      auth_note: "Authorization: Bearer " + LONG_TOKEN.slice(0, 40),
      status: i === 2 ? "disabled" : "active",
      note: LONG_ZH.slice(0, 30),
      group_id: i < 2 ? "grp_api_official" : null,
      created_at: NOW - i * DAY,
    })),
  }),
  "/api/auto-skill/status": () => {
    const scope = (scopeName, agentName, stale) => ({
      scope: scopeName,
      agent_id: agentName ? scopeName : null,
      agent_name: agentName,
      agent_status: agentName ? "active" : null,
      exists: true,
      skill_id: "skill_auto_" + scopeName,
      skill_name: agentName ? "openmos-对接-" + agentName : "openmos-对接",
      version: "20270101-1",
      generated_at: NOW - 2 * HOUR,
      build_id: "layout1",
      stale: !!stale,
      stale_reason: stale ? "注册表与连接已变化" : "",
      stale_reasons: stale ? ["注册表与连接已变化"] : [],
      tool_count: agentName ? 42 : 60,
      content: "# openmos-对接\n\n## 3. 办事顺序\n\n- 先查共享信息再回答\n- 删除与高危操作先确认\n",
    });
    return {
      ok: true,
      build_id: "layout1",
      rules: { content: "- 先查共享信息再回答\n- 删除与高危操作先确认", updated_at: NOW - DAY, default_content: "- 先查共享信息再回答" },
      global: scope("global", null, false),
      agents: [scope("agt_orchestrator_primary_1", "编排 Agent", false), scope("agt_orchestrator_primary_2", "研究 Agent", true)],
      broken_refs: [{ skill_id: "skill_1", skill_name: "wrangler-deploy", invalid_tools: ["shared_info_teleport"] }],
      summary: { generated_count: 3, stale_count: 1, latest_generated_at: NOW - 2 * HOUR, stale_reasons: ["注册表与连接已变化"] },
    };
  },
  // API 页签的 CloudMail 分组。相对时间按请求时刻算，截图里能稳定读到「2 天前」。
  "/api/cloudmail": () => {
    const now = Date.now();
    return {
      ok: true,
      connections: [
        {
          id: "cm_edge",
          name: "EdgeMail",
          base: "https://edge.mail.internal/api",
          email: "edge@example.com",
          enabled: 1,
          version: 3,
          max_rate: 30,
          max_concurrent: 2,
          accounts: [],
          created_at: now - 6 * DAY,
          last_activity_at: now - 2 * DAY,
        },
        {
          id: "cm_warp",
          name: "WarpMail",
          base: "https://warp.mail.internal/api",
          email: "warp@example.com",
          enabled: 1,
          version: 2,
          max_rate: 30,
          max_concurrent: 2,
          accounts: [],
          created_at: now - 5 * DAY,
          last_activity_at: now - 2 * DAY,
        },
        {
          id: "cm_long",
          name: "内部邮路 · " + LONG_ZH.slice(0, 28),
          base: "https://" + LONG_DOMAIN + "/api",
          email: LONG_EMAIL,
          enabled: 0,
          version: 1,
          max_rate: 10,
          max_concurrent: 1,
          accounts: [],
          created_at: now - 4 * DAY,
          last_activity_at: now - 3 * HOUR,
        },
      ],
      grants: [],
      links: [],
      apps: [],
      agents: [
        { id: "agt_1", name: "编排 Agent" },
        { id: "agt_2", name: "值守 Agent" },
      ],
      permissionClasses: [],
    };
  },
  "/api/agenda/sources": () => ({
    ok: true,
    sources: [
      { collection_id: "col_gcal", collection_name: "Google 日历", account_id: "acc_gcal", account_label: "exampleuser@example.com", kind: "calendar", status: "ok", color: "#CC785C", enabled: true, visible: true, reminder_enabled: true, last_synced_at: NOW - HOUR },
      { collection_id: "col_dida", collection_name: "滴答清单 · 工作", account_id: "acc_dida", account_label: "work", kind: "todo", status: "ok", color: "#5E7F3B", enabled: true, visible: true, reminder_enabled: false, last_synced_at: NOW - 2 * HOUR },
      { collection_id: "col_outlook", collection_name: "Outlook 日历 " + LONG_ZH.slice(0, 10), account_id: "acc_outlook", account_label: LONG_EMAIL, kind: "calendar", status: "error", color: "#4F6D8A", enabled: true, visible: false, reminder_enabled: true, last_synced_at: 0 },
    ],
  }),
  "/api/agenda/accounts": () => ({
    ok: true,
    accounts: [
      { id: "acc_gcal", provider: "google", label: "exampleuser@example.com", enabled: 1, auth_status: "ok", collection_count: 1, remote_account_id: "exampleuser@example.com" },
      { id: "acc_dida", provider: "dida365", label: "work", enabled: 1, auth_status: "ok", collection_count: 1, remote_account_id: "work" },
      { id: "acc_outlook", provider: "microsoft", label: LONG_EMAIL, enabled: 0, auth_status: "reauth", collection_count: 1, remote_account_id: LONG_EMAIL },
    ],
  }),
  "/api/agenda/settings": () => ({
    ok: true,
    settings: { display_timezone: "Asia/Shanghai", default_local_time: "09:00" },
  }),
  "/api/agenda/pins": () => ({
    ok: true,
    pins: Array.from({ length: 3 }, (_, i) => ({
      pin_id: "pin_" + i,
      item_kind: "event",
      item_id: "evt_" + i,
      label: ["项目发布日", "季度复盘", LONG_ZH.slice(0, 10)][i],
      state: i === 2 ? "invalid" : "counting",
      days: i === 0 ? 0 : 12 - i * 4,
      countdown_mode: "days",
      next_at: NOW + (12 - i * 4) * DAY,
      item: { title: ["项目发布日", "季度复盘", LONG_ZH.slice(0, 10)][i], all_day: true, start_date: "2026-12-24", source: { account_label: "exampleuser@example.com", collection_name: "Google 日历" } },
    })),
  }),
  "/api/agenda/events": (url) => {
    const from = Number(url.searchParams.get("from") || 0);
    const limit = Number(url.searchParams.get("limit") || 100);
    const spanning = url.searchParams.get("limit") === "200";
    const count = spanning ? 14 : 6;
    const items = Array.from({ length: count }, (_, i) => ({
      id: "evt_" + (spanning ? 100 + i : i),
      kind: "event",
      title: [
        "周会 · 同步进度与风险",
        LONG_ZH.slice(0, 26),
        "客户回访 " + (i + 1),
        LONG_NOSPACE,
        "发布窗口",
        "夜间批处理",
      ][i % 6],
      start: Math.max(from, NOW) + i * 5 * HOUR,
      end: Math.max(from, NOW) + i * 5 * HOUR + HOUR,
      all_day: i % 5 === 4,
      status: i % 7 === 3 ? "tentative" : "confirmed",
      location: i % 3 === 0 ? "线上会议 · " + LONG_DOMAIN : "",
      source: { account_label: "exampleuser@example.com", collection_name: "Google 日历" },
      collection_id: "col_gcal",
      stale: i === 5,
      last_synced_at: NOW - HOUR,
      remote_url: LONG_URL,
      note: i === 1 ? LONG_ZH : "",
    }));
    return { ok: true, items: items.slice(0, limit), next_cursor: null };
  },
  "/api/agenda/todos": () => ({
    ok: true,
    items: Array.from({ length: 8 }, (_, i) => ({
      id: "todo_" + i,
      kind: "todo",
      title: ["补齐备份校验", LONG_ZH.slice(0, 22), "更新接入文档", LONG_NOSPACE, "轮换令牌", "整理告警", "核对账单", "清理会话"][i],
      status: i % 3 === 0 ? "completed" : "needs_action",
      due_at: NOW - (i - 2) * 6 * HOUR,
      due_date: "2026-12-2" + (i % 9),
      source: { account_label: "work", collection_name: "滴答清单 · 工作" },
      collection_id: "col_dida",
      stale: false,
    })),
    next_cursor: null,
  }),
  "/api/agenda/feeds": () => ({
    ok: true,
    feeds: Array.from({ length: 3 }, (_, i) => ({
      id: "feed_" + i,
      label: ["工作台订阅", "手机订阅 · " + LONG_ZH.slice(0, 10), LONG_NOSPACE][i],
      url: "https://openmos.example/api/agenda/feeds/" + LONG_NOSPACE + i + ".ics",
      collections: [["col_gcal", "col_dida"], ["col_outlook"], []][i],
      mode: ["full", "busy", "no_notes"][i],
      include_todos: i !== 1,
      last_used_at: i === 2 ? 0 : NOW - i * 5 * HOUR,
      revoked: i === 2,
    })),
  }),
  "/api/agenda/reminders": () => ({
    ok: true,
    rules: Array.from({ length: 4 }, (_, i) => ({
      id: "rule_" + i,
      scope_kind: ["global", "collection", "item", "global"][i],
      scope_id: [null, "col_gcal", "evt_1", null][i],
      offset_minutes: [10, 30, 60, 1440][i],
      local_time: null,
      timezone: "Asia/Shanghai",
      channels_json: "[]",
      enabled: i === 3 ? 0 : 1,
    })),
    channels: [
      { id: "chan_0", kind: "webhook", enabled: 1, created_at: NOW - 3 * DAY },
      { id: "chan_1", kind: "webhook", enabled: 0, created_at: NOW - 5 * DAY },
    ],
    jobs: Array.from({ length: 3 }, (_, i) => ({ id: "job_" + i, updated_at: NOW - i * HOUR, status: "queued", attempts: i + 1 })),
  }),
  "/api/agenda/channels": () => ({ ok: true, channels: [{ id: "chan_0", kind: "webhook", label: "企业微信机器人", enabled: 1 }] }),
  "/api/vault/entries": () => ({
    ok: true,
    entries: Array.from({ length: 9 }, (_, i) => ({
      id: "entry_" + i,
      name: ["GitHub 备份仓库", "Cloudflare API", "阿里云主账号", LONG_NOSPACE, "WebDAV 网盘", "Stripe 测试密钥", "Notion 集成", LONG_EMAIL, "自建 Gitea"][i],
      url: i === 3 ? LONG_URL : "https://" + ["github.com", "dash.cloudflare.com", "account.aliyun.com", "", "dav.example.com", "dashboard.stripe.com", "notion.so", "", "git.internal"][i],
      username: ["chuyiyue", LONG_EMAIL, "root@" + LONG_DOMAIN, "svc-account", "backup", "sk_test_" + LONG_NOSPACE, "notion-owner", "readonly", "admin"][i],
      has_password: true,
      note: i === 2 ? LONG_ZH.slice(0, 40) : "",
      group_id: i < 4 ? "vgrp_cloud" : null,
      updated_at: NOW - i * 11 * HOUR,
    })),
  }),
  "/api/vault/gateways": () => ({
    ok: true,
    gateways: [
      { id: "gw_0", name: "OpenRouter 免费模型", kind: "api", account: "", base_url: "https://openrouter.ai/", status: "paused", group_id: null, has_key: true, updated_at: NOW },
      { id: "gw_1", name: "自建中转 " + LONG_NOSPACE, kind: "api", account: "", base_url: LONG_URL, status: "active", group_id: "vgrp_cloud", has_key: true, updated_at: NOW - DAY },
      { id: "gw_2", name: "Codex CLI", kind: "cli", account: LONG_EMAIL, base_url: "https://chatgpt.com/codex", status: "active", group_id: null, has_key: true, updated_at: NOW - 2 * DAY },
      { id: "gw_3", name: "Grok CLI", kind: "cli", account: "grok-user@example.com", base_url: "https://x.ai/cli", status: "active", group_id: "vgrp_dev", has_key: true, updated_at: NOW - 3 * DAY },
    ],
  }),
  "/api/vault/groups": () => ({
    ok: true,
    groups: [
      { id: "vgrp_cloud", name: "云服务账号" },
      { id: "vgrp_dev", name: "开发与仓库 " + LONG_ZH.slice(0, 8) },
    ],
  }),
  "/api/vault/gateway-usage": () => ({
    ok: true,
    username: "chuyiyue",
    period: "all",
    fetched_at: new Date(NOW).toISOString(),
    stats: { stale: false, data: {
      dateRange: { start: "2026-11-18", end: "2026-12-25" },
      updatedAt: new Date(NOW).toISOString(),
      stats: { totalTokens: 3477974969, totalCost: 1023.1344, inputTokens: 88513233,
        outputTokens: 41200000, cacheReadTokens: 3200000000, cacheWriteTokens: 120000000,
        reasoningTokens: 28000000, activeDays: 37 },
    } },
    daily: { stale: false, data: { dateRange: null, updatedAt: null,
      rows: Array.from({ length: 21 }, (_, i) => ({
        label: "2026-12-" + String(i + 5).padStart(2, "0"),
        tokens: 40000000 + ((i * 37) % 9) * 18000000, cost: 12 + i,
      })) } },
    models: { stale: false, data: { dateRange: null, updatedAt: null, rows: [
      { label: "claude-sonnet-4.5", tokens: 1800000000, cost: 520.5 },
      { label: "gpt-5.1", tokens: 900000000, cost: 310.25 },
      { label: "mistral-large-3", tokens: 420000000, cost: 98.4 },
      { label: "glm-5.3", tokens: 210000000, cost: 41.2 },
      { label: "deepseek-v4-flash", tokens: 90000000, cost: 12.8 },
    ] } },
  }),
  "/api/vault/auth/entries": () => ({
    ok: true,
    sources: [{ sourceId: "src_1", name: "auth.oonn.me", type: "kv", mode: "mirror" }],
    tags: [{ sourceId: "src_1", tag: "工作" }, { sourceId: "src_1", tag: "重要" }],
    entries: Array.from({ length: 6 }, (_, i) => ({
      id: "auth_" + i, source_id: "src_1", type: "totp",
      issuer: ["GitHub", "Cloudflare", "阿里云", "AWS", "Notion", "Stripe"][i],
      account: ["chuyiyue", LONG_EMAIL, "root", "backup", "notion-owner", "finance"][i],
      tags: i % 3 === 0 ? ["工作"] : [],
    })),
    total: 6,
  }),
  "/api/account/profile": () => ({
    ok: true,
    profile_username: "exampleuser",
    avatar_color: "avatar-2",
    avatar_icon: "star",
    has_custom_avatar: false,
  }),
  "/api/account/totp": () => ({ ok: true, enabled: false, recovery_left: 8 }),
  "/api/account/github": () => ({ ok: true, bound: true, login: "chuyiyue", bound_at: NOW - 30 * DAY }),
  "/api/account/sessions": () => ({
    ok: true,
    sessions: Array.from({ length: 6 }, (_, i) => ({
      id: "sess_" + i,
      current: i === 0,
      created_at: NOW - i * DAY,
      last_seen_at: NOW - i * HOUR,
      ip: "203.0.113." + (20 + i),
      user_agent:
        i === 0
          ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36"
          : "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
    })),
  }),
  "/api/system/info": () => ({
    ok: true,
    version: "1.4.0",
    build_commit: "789f17f",
    database_name: "hivemos",
    domain: LONG_DOMAIN,
    mcp_tools: 24,
    counts: { agents: 8, mcp_servers: 12, shared_info: 24, tasks: 37, calendars: 5, events: 128, machines: 9, vault_entries: 17 },
    cron: { interval_hours: 1, schedule: "0 * * * *", last_run_at: NOW - 12 * MIN, active: true },
    services: [
      { key: "repo", label: "仓库存储", status: "ok", summary: "chuyiyue/openmos-config · 切读 4/4", href: "/settings/system/storage" },
      { key: "storage", label: "文件存储", status: "ok", summary: "12 个文件 · 700.0 MB / 10.0 GB", href: "/storage" },
      { key: "auth", label: "Auth 验证码", status: "ok", summary: "https://auth.oonn.me", href: "/settings/system/sources" },
      { key: "cloudmail", label: "CloudMail", status: "warn", summary: "1/1 个连接启用 · 失败 2 次", href: "/mcp-skills/api#cloudmail" },
      { key: "onpush", label: "OnPush 通知", status: "ok", summary: "已链接 · 2 个渠道 · 接收已开启", href: "/notifications" },
      { key: "agenda", label: "日程数据源", status: "warn", summary: "3 个账户 · 1 个需重新授权 · OAuth 应用 1/4 已登记", href: "/settings/system/sources" },
      { key: "gateway", label: "模型网关", status: "ok", summary: "3/4 个渠道启用", href: "/gateway" },
      { key: "backup", label: "备份", status: "gap", summary: "没有启用的备份目标", href: "/settings/system/backup" },
      { key: "tokens", label: "tokens.ci 用量", status: "ok", summary: "账号 chuyiyue", href: "/settings/system/sources" },
    ],
  }),
  "/api/settings": () => ({
    ok: true,
    settings: { cron_interval_hours: 6, sidebar_pin_limit: 8, tokens_ci_user: "chuyiyue", cron_task_hours: { snapshots: -1, agenda: 1, connections: -1, backup: 24 }, sidebar_widgets: { pages: [["pulse", null, null, null], ["mcp", "calls", "agents", "shared_info"]] } },
  }),
  "/api/backup": () => ({
    ok: true,
    backup: {
      schedule: { auto_enabled: true, target: "github", last_summary: { at: NOW - 15 * HOUR, trigger: "scheduled", target: "github", ok: true, files: 128, bytes: 5242880, duration_ms: 3200 }, last_success_at: NOW - 15 * HOUR },
      targets: {
        github: { enabled: true, owner: "chuyiyue", repo: "openmos-backup", branch: "main", path_prefix: "data/snapshots", visibility: "private", has_token: true },
        webdav: { enabled: false, base_url: LONG_URL, username: LONG_EMAIL, remote_dir: "openmos/" + LONG_NOSPACE, has_password: false },
      },
      interval_hours: 24,
      next_due_at: NOW + 9 * HOUR,
    },
  }),
  "/api/v1/auth/config": () => ({ ok: true, github_enabled: true }),
};

// 所有未列出的 GET 回一个可用的空壳；写请求回 ok，方便走查时点按钮。
const FALLBACK = {
  entries: [], records: [], groups: [], agents: [], machines: [], servers: [], apps: [], skills: [], apis: [],
  pins: [], items: [], feeds: [], rules: [], channels: [], jobs: [],
  sessions: [], gateways: [], connections: [], audit: [], targets: {}, settings: {}, counts: {},
};

// ---- 静态服务 + mock ---------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function isBlank(value) {
  return value === null || value === undefined || value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
}

// 深补空字段：让未单独写种子的接口也能拿到页面脚本期待的键。
function backfill(value, depth = 0) {
  if (depth > 3 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((entry) => backfill(entry, depth + 1));
  const out = { ...value };
  for (const [key, shell] of Object.entries(FALLBACK)) {
    if (isBlank(out[key])) out[key] = JSON.parse(JSON.stringify(shell));
  }
  return out;
}

function seedFor(pathname, url) {
  const handler = SEED[pathname];
  if (handler) return { status: 200, text: JSON.stringify(handler(url)) };
  if (/^\/api\/(vault\/)?reveal$|reveal-tokens$|rotate$/.test(pathname)) {
    return { status: 200, text: JSON.stringify({ ok: true, reveal: { value: LONG_TOKEN, kind: "token" }, token: LONG_TOKEN }) };
  }
  if (/^\/api\/agenda\/oauth-apps\//.test(pathname)) {
    const provider = pathname.split("/").pop();
    return { status: 200, text: JSON.stringify({ ok: true, app: provider === "dida365" ? { provider, client_id: "dida-client-id", secret_configured: true, tenant: null } : null }) };
  }
  if (/^\/api\/auto-skill\/agent\//.test(pathname)) {
    return { status: 200, text: JSON.stringify({ ok: true, item: {
      scope: pathname.split("/").pop(), agent_id: pathname.split("/").pop(), agent_name: "编排 Agent",
      agent_status: "active", exists: true, skill_id: "skill_auto_agent", skill_name: "openmos-对接-编排 Agent",
      version: "20270101-1", generated_at: NOW - 2 * HOUR, build_id: "layout1", stale: false,
      stale_reason: "", stale_reasons: [], tool_count: 42, content: "# openmos-对接\n",
    }, rules: { content: "- 先查共享信息再回答", updated_at: NOW - DAY, default_content: "- 先查共享信息再回答" } }) };
  }
  if (pathname === "/api/vault/auth/settings") {
    return { status: 200, text: JSON.stringify({ ok: true, configured: true, endpoint: "auth.oonn.me" }) };
  }
  if (/^\/api\/agenda\/items\//.test(pathname)) {
    return {
      status: 200,
      text: JSON.stringify({
        ok: true,
        item: {
          id: pathname.split("/").pop(),
          kind: "event",
          title: LONG_ZH.slice(0, 30),
          start: NOW + HOUR,
          end: NOW + 2 * HOUR,
          status: "confirmed",
          location: "线上会议 · " + LONG_DOMAIN,
          note: LONG_ZH,
          remote_url: LONG_URL,
          source: { account_label: "exampleuser@example.com", collection_name: "Google 日历" },
          last_synced_at: NOW - HOUR,
        },
      }),
    };
  }
  if (pathname.startsWith("/api/")) {
    return { status: 200, text: JSON.stringify(backfill({ ok: true })) };
  }
  return null;
}

function startServer(port) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    if (pathname.startsWith("/api/") || pathname === "/mcp") {
      const seeded = req.method === "GET" || req.method === "HEAD" ? seedFor(pathname, url) : { status: 200, text: JSON.stringify(backfill({ ok: true })) };
      const answer = seeded || { status: 200, text: JSON.stringify(backfill({ ok: true })) };
      res.writeHead(answer.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : answer.text);
      return;
    }
    // 静态资源：目录名或无扩展名的页面路径走 html_handling: auto-trailing-slash；
    // 页签子路径与设置层级路径映射回页面文件（与 Worker PAGE_ASSETS 对齐）
    const PAGE_ASSETS = {
      "/calls": "/", "/logs": "/",
      "/shared-info/docs": "/shared-info", "/machines/hosts": "/machines", "/machines/edge": "/machines", "/machines/proxy": "/machines",
      "/mcp-skills/skills": "/mcp-skills", "/mcp-skills/api": "/mcp-skills",
      "/agenda/calendar": "/agenda", "/agenda/todos": "/agenda", "/agenda/sources": "/agenda",
      "/vault/guide": "/vault", "/vault/totp": "/vault",
      "/vault/password-managers": "/password-managers", "/c/layout-fixture": "/collect",
      "/gateway/channels": "/gateway", "/gateway/cli": "/gateway",
      "/settings/personal/account": "/settings", "/settings/personal/sessions": "/settings",
      "/settings/system/features": "/settings", "/settings/system/sources": "/settings",
      "/settings/system/storage": "/settings", "/settings/system/backup": "/settings",
      "/settings/system/info": "/settings", "/settings/system/ai": "/settings", "/settings/system/auto-skill": "/settings",
    };
    const assetPath = PAGE_ASSETS[pathname] || pathname;
    let filePath = join(PUBLIC_DIR, normalize(assetPath).replace(/^(\.\.[/\\])+/, ""));
    if (assetPath === "/") filePath = join(PUBLIC_DIR, "index.html");
    if (assetPath.endsWith("/") && assetPath !== "/") filePath = join(filePath, "index.html");
    if (!extname(filePath) && existsSync(filePath + ".html")) filePath += ".html";
    try {
      const data = await readFile(filePath);
      res.writeHead(200, {
        "content-type": MIME[extname(filePath)] || "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(data);
    } catch {
      const notFound = await readFile(join(PUBLIC_DIR, "404.html")).catch(() => null);
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end(notFound || "not found");
    }
  });
  return new Promise((done) => server.listen(port || 0, "127.0.0.1", () => done(server)));
}

// ---- 页面清单 ----------------------------------------------------------
// tab：页签（.page-tab 的 data-tab 或文本），点击后才截。
// sub：保险库子层这类二级切换。
// prepare：截前额外动作（开弹窗、开菜单、开抽屉）。

const PAGES = [
  { name: "overview", path: "/" },
  { name: "overview-calls", path: "/calls" },
  { name: "overview-oplog", path: "/logs" },
  { name: "agents", path: "/agents" },
  { name: "machines", path: "/machines" },
  { name: "machines-hosts", path: "/machines/hosts" },
  { name: "machines-edge", path: "/machines/edge" },
  { name: "machines-proxy", path: "/machines/proxy" },
  { name: "shared-info", path: "/shared-info" },
  { name: "shared-docs", path: "/shared-info/docs" },
  { name: "mcp", path: "/mcp-skills" },
  { name: "mcp-skills", path: "/mcp-skills/skills" },
  { name: "mcp-apis", path: "/mcp-skills/api" },
  { name: "agenda", path: "/agenda" },
  { name: "agenda-calendar", path: "/agenda/calendar" },
  { name: "agenda-todos", path: "/agenda/todos" },
  { name: "agenda-sources", path: "/agenda/sources" },
  { name: "vault", path: "/vault" },
  { name: "vault-totp", path: "/vault/totp" },
  { name: "gateway", path: "/gateway" },
  { name: "gateway-channels", path: "/gateway/channels" },
  { name: "gateway-cli", path: "/gateway/cli" },
  { name: "settings", path: "/settings/personal/account" },
  { name: "settings-features", path: "/settings/system/features" },
  { name: "settings-sources", path: "/settings/system/sources" },
  { name: "settings-storage", path: "/settings/system/storage" },
  { name: "settings-backup", path: "/settings/system/backup" },
  { name: "notifications", path: "/notifications" },
  { name: "settings-ai", path: "/settings/system/ai" },
  { name: "settings-auto-skill", path: "/settings/system/auto-skill" },
  { name: "storage", path: "/storage" },
  { name: "password-managers", path: "/vault/password-managers" },
  { name: "collect", path: "/c/layout-fixture" },
  { name: "login", path: "/login" },
  { name: "notfound", path: "/this-page-does-not-exist" },
];

// ---- 页面内断言 --------------------------------------------------------

const ASSERT_SCRIPT = String.raw`
(() => {
  const out = { docWidth: 0, clientWidth: 0, overflowX: 0, offenders: [], leftOffenders: [], groups: [], buttonOverflow: [], clippedText: [], menus: [], topbar: [] };
  const root = document.documentElement;
  out.docWidth = Math.round(root.scrollWidth);
  out.clientWidth = Math.round(root.clientWidth);
  out.overflowX = Math.max(0, out.docWidth - out.clientWidth);
  const vw = root.clientWidth;
  const visible = (el) => {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0.5 && rect.height > 0.5;
  };
  // 祖先带 overflow-x 滚动/裁剪的盒子自己会处理横向溢出（设置页手机导航条、代码块等），
  // 它们和它们的子元素不参与“越界”判定
  const insideClipper = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const style = getComputedStyle(p);
      if (style.overflowX !== "visible") return true;
      p = p.parentElement;
    }
    return false;
  };
  const describe = (el) => {
    const cls = String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "")
      .trim().split(/\s+/).filter(Boolean).slice(0, 4).join(".");
    const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 24);
    return el.tagName.toLowerCase() + (cls ? "." + cls : "") + (el.id ? "#" + el.id : "") + (text ? "[" + text + "]" : "");
  };
  // 1) 越界元素：右缘超出视口 > 1px 的可见盒（只记最外层：祖先越界就跳过子节点，
  //    并跳过自带滚动条的盒子——那是内容滚动，不是布局错位）
  const offenders = new Map();
  for (const el of document.querySelectorAll("body *:not(script):not(style):not(link):not(meta):not(title)")) {
    if (el.closest("dialog:not([open])")) continue;
    if (!visible(el)) continue;
    if (insideClipper(el)) continue;
    const rect = el.getBoundingClientRect();
    const over = rect.right - vw;
    if (over <= 1) continue;
    if (rect.right <= 0) continue;
    let parentOver = false;
    let p = el.parentElement;
    while (p && p !== document.body) {
      const pr = p.getBoundingClientRect();
      if (pr.right - vw > 1) { parentOver = true; break; }
      p = p.parentElement;
    }
    if (parentOver) continue;
    const key = describe(el);
    const prev = offenders.get(key);
    if (!prev || prev.over < over) offenders.set(key, { selector: key, over: Math.round(over), text: (el.textContent || "").trim().slice(0, 40) });
  }
  out.offenders = [...offenders.values()].sort((a, b) => b.over - a.over).slice(0, 24);
  // 1b) 左缘越界：可见盒的左缘跑到视口左侧 > 1px，记 -Npx（与右侧同一套口径：
  //     祖先越界就只记最外层）。
  //     与右侧不同的一点：.sidebar 为了纵向滚动设了 overflow-y: auto，按 CSS 规范
  //     另一个轴的 visible 会被算成 auto，于是它被 insideClipper 当成“自己会裁剪
  //     横向溢出”而整支跳过——账号头像向左溢出的 -6px 就永远报不出来。这里把
  //     侧栏这个“伪横向裁剪器”摘掉：它只裁纵向，不裁横向（横向溢出会把整个页
  //     面顶宽，由 scrollWidth 断言兜住）。
  //     屏幕外抽屉（未展开、translateX(-100%)）靠 rect.right <= 0 跳过。
  const clippedByLeft = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const style = getComputedStyle(p);
      const sideScrollOnly = p.classList.contains("sidebar") && style.overflowX === "auto" && style.overflowY === "auto";
      if (style.overflowX !== "visible" && !sideScrollOnly) return true;
      p = p.parentElement;
    }
    return false;
  };
  const leftOffenders = new Map();
  for (const el of document.querySelectorAll("body *:not(script):not(style):not(link):not(meta):not(title)")) {
    if (el.closest("dialog:not([open])")) continue;
    if (!visible(el)) continue;
    if (clippedByLeft(el)) continue;
    const rect = el.getBoundingClientRect();
    const under = -rect.left;
    if (under <= 1) continue;
    if (rect.right <= 0) continue;
    let parentUnder = false;
    let p = el.parentElement;
    while (p && p !== document.body) {
      if (p.getBoundingClientRect().left < -1) { parentUnder = true; break; }
      p = p.parentElement;
    }
    if (parentUnder) continue;
    const key = describe(el);
    const prev = leftOffenders.get(key);
    if (!prev || prev.over < under) leftOffenders.set(key, { selector: key, over: Math.round(under), text: (el.textContent || "").trim().slice(0, 40) });
  }
  out.leftOffenders = [...leftOffenders.values()].sort((a, b) => b.over - a.over).slice(0, 24);
  // 2) 同排卡片等高：按 top 升序扫描，和当前行首 top 相差超过 8px 视为换行
  for (const list of document.querySelectorAll(".card-grid, .stat-grid, .list, .totp-grid, .card-actions, .add-bar, .page-head-actions, .manage-actions")) {
    if (!visible(list)) continue;
    const kids = [...list.children].filter(visible);
    if (kids.length < 2) continue;
    // 按 top 升序扫描：和当前行首 top 相差超过 8px 就换行
    const sorted = kids
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    const rows = [];
    let current = null;
    for (const item of sorted) {
      if (!current || Math.abs(item.rect.top - current.top) > 8) {
        current = { top: Math.round(item.rect.top), items: [] };
        rows.push(current);
      }
      current.items.push(item.el);
    }
    for (const { items: row } of rows) {
      if (row.length < 2) continue;
      const heights = row.map((n) => Math.round(n.offsetHeight));
      const min = Math.min(...heights);
      const max = Math.max(...heights);
      if (max - min > 1) {
        out.groups.push({ selector: describe(list), row: row.length, heights, diff: max - min });
      }
    }
  }
  out.groups = out.groups.slice(0, 16);
  // 3) 文字溢出：可滚动盒子里实际内容宽超过内容盒即为截断/溢出。
  //    带 overflow: hidden 且没有 text-overflow: ellipsis 的按钮算“文字截断
  //    无省略号”，单独标红；其余（省略号、滚动容器）只记录不判定失败。
  const clipped = (el) => {
    const over = el.scrollWidth - el.clientWidth;
    if (over <= 1) return null;
    const style = getComputedStyle(el);
    const hides = style.overflowX === "hidden" || style.overflowX === "clip";
    const ellipsis = style.textOverflow === "ellipsis";
    return { over: Math.round(over), hides, ellipsis };
  };
  for (const btn of document.querySelectorAll("button, a.button, .page-tab, .segment, .guide-tab, .cs-btn, .tag, .badge")) {
    if (!visible(btn)) continue;
    const found = clipped(btn);
    if (!found) continue;
    out.buttonOverflow.push({
      selector: describe(btn),
      over: found.over,
      truncation: found.hides && !found.ellipsis,
      text: (btn.textContent || "").trim().slice(0, 30),
    });
  }
  out.buttonOverflow = out.buttonOverflow.slice(0, 16);
  // 3b) 正文级截断：名称、元信息、行内文本被裁掉而且没有省略号。
  //     .alert-text / .feed li > span 这类正文块用 overflow-wrap 换行，行数会
  //     增加而不会横向裁字，scrollWidth 不超内容盒，不参与判定。
  for (const el of document.querySelectorAll(".record-name, .device-name, .device-state, .kv dd, .card-meta dd, .session-title h3, .cs-label, .manage-info-name, .stat-hint")) {
    if (!visible(el)) continue;
    const found = clipped(el);
    if (!found || found.ellipsis) continue;
    out.clippedText.push({ selector: describe(el), over: found.over, text: (el.textContent || "").trim().slice(0, 30) });
  }
  out.clippedText = out.clippedText.slice(0, 16);
  // 4) 浮层（下拉/菜单/弹窗）：必须向下开且在视口内
  for (const menu of document.querySelectorAll(".cs-list, .pop-menu, .group-manager-pop")) {
    if (!visible(menu)) continue;
    const rect = menu.getBoundingClientRect();
    const anchor = menu.parentElement ? menu.parentElement.getBoundingClientRect() : null;
    out.menus.push({
      selector: describe(menu),
      opensDown: anchor ? rect.top >= anchor.top : null,
      insideViewport: rect.left >= -1 && rect.right <= vw + 1,
      height: Math.round(rect.height),
    });
  }
  for (const dialog of document.querySelectorAll("dialog[open]")) {
    const rect = dialog.getBoundingClientRect();
    out.menus.push({
      selector: describe(dialog),
      opensDown: null,
      insideViewport: rect.left >= -1 && rect.right <= vw + 1,
      height: Math.round(rect.height),
    });
  }
  // 5) 顶栏（全站口径 用户 2026-12-27）：标题完整显示不截断，
  //    切换条不溢出右缘。逐页逐宽度都查，390 尤其。
  const title = document.querySelector(".topbar-title");
  if (title && visible(title)) {
    const rect = title.getBoundingClientRect();
    if (title.scrollWidth > title.clientWidth + 1) {
      out.topbar.push({ kind: "标题截断", text: (title.textContent || "").trim(), over: Math.round(title.scrollWidth - title.clientWidth) });
    }
    if (rect.right > vw + 1) out.topbar.push({ kind: "标题溢出右缘", text: (title.textContent || "").trim(), over: Math.round(rect.right - vw) });
    if (!title.textContent.trim()) out.topbar.push({ kind: "标题为空", text: "", over: 0 });
  }
  for (const tabs of document.querySelectorAll(".topbar-tabs")) {
    if (!visible(tabs)) continue;
    const rect = tabs.getBoundingClientRect();
    if (rect.right > vw + 1) out.topbar.push({ kind: "切换条溢出右缘", text: (tabs.textContent || "").trim().slice(0, 30), over: Math.round(rect.right - vw) });
    if (rect.left < -1) out.topbar.push({ kind: "切换条溢出左缘", text: "", over: Math.round(-rect.left) });
  }
  return out;
})()
`;

// ---- 主流程 ------------------------------------------------------------

function resolveCore(cliCore) {
  const candidates = [cliCore, process.env.PLAYWRIGHT_CORE, "/tmp/playwright-core", "/tmp/pw/node_modules/playwright-core"];
  for (const candidate of candidates) {
    if (candidate && existsSync(join(candidate, "index.js"))) return candidate;
    if (candidate && existsSync(join(candidate, "package.json"))) return candidate;
  }
  return null;
}

async function openDialogs(page) {
  // 代表浮层：卡片管理弹窗（最密的一种）、确认弹窗、下拉。
  const opened = await page.evaluate(() => {
    const zone = document.querySelector("[data-manage]");
    if (!zone) return false;
    zone.click();
    return true;
  });
  await page.waitForTimeout(450);
  return opened;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(await readFile(fileURLToPath(import.meta.url), "utf8").then((s) => s.split("\n").slice(0, 40).join("\n")));
    return;
  }
  const corePath = resolveCore(args.core);
  if (!corePath) {
    console.error("找不到 playwright-core。先 `npm i --prefix /tmp/layout-harness playwright-core`，再用 --core 指向它。");
    process.exit(2);
  }
  // playwright-core 是 CommonJS：ESM 下具名导出不稳，取默认导出的对象再拿 chromium
  const loaded = await import(pathToFileURL(join(corePath, "index.js")).href);
  const chromium = (loaded.default || loaded).chromium;

  const selected = args.pages ? PAGES.filter((p) => args.pages.includes(p.name)) : PAGES;
  const server = await startServer(args.port);
  const base = "http://127.0.0.1:" + server.address().port;
  await mkdir(args.out, { recursive: true });

  const browser = await chromium.launch({ executablePath: args.chromium, args: ["--no-sandbox", "--font-render-hinting=none"] });

  // --probe：单页单宽度，把某个选择器（或整页）的盒模型挖出来，排查用
  if (args.probe) {
    const entry = selected[0] || PAGES[0];
    const width = args.widths[0];
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: args.themes[0] });
    await context.addInitScript((value) => {
      try { localStorage.setItem("openmos-theme", value); } catch (error) { /* ignore */ }
    }, args.themes[0]);
    const page = await context.newPage();
    page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
    await page.goto(base + entry.path, { waitUntil: "load" });
    await page.waitForTimeout(500);
    const info = await page.evaluate((selector) => {
      const nodes = [...document.querySelectorAll(selector)];
      return nodes.slice(0, 12).map((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          tag: el.tagName.toLowerCase(),
          cls: el.className,
          rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height), right: Math.round(rect.right) },
          scrollW: el.scrollWidth,
          clientW: el.clientWidth,
          display: style.display,
          position: style.position,
          width: style.width,
          minWidth: style.minWidth,
          whiteSpace: style.whiteSpace,
          overflow: style.overflow,
          parent: el.parentElement ? el.parentElement.tagName.toLowerCase() + "." + el.parentElement.className : null,
        };
      });
    }, args.probe);
    console.log(JSON.stringify(info, null, 2));
    await browser.close();
    server.close();
    return;
  }

  const problems = [];
  const shots = [];

  for (const theme of args.themes) {
    for (const width of args.widths) {
      const context = await browser.newContext({
        viewport: { width, height: width <= 480 ? 844 : 900 },
        deviceScaleFactor: 1,
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      await context.addInitScript((value) => {
        try {
          localStorage.setItem("openmos-theme", value);
          localStorage.setItem("openmos-sidebar", "expanded");
        } catch (error) {
          /* ignore */
        }
      }, theme);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (err) => errors.push(String(err.message || err)));

      for (const entry of selected) {
        await page.goto(base + entry.path, { waitUntil: "load" });
        await page.waitForTimeout(520);
        const shotBase = entry.name + "-" + width + "-" + theme;
        const geo = await page.evaluate(ASSERT_SCRIPT);
        const record = { page: entry.name, path: entry.path, width, theme, geo, errors: [...errors] };
        errors.length = 0;
        if (!args.onlyAssert) {
          await page.screenshot({ path: join(args.out, shotBase + ".png"), fullPage: true });
          shots.push(shotBase + ".png");
        }

        // 浮层：1280 与 390 各开一个代表弹窗（卡片管理弹窗）
        if (!args.onlyAssert && (width === 1280 || width === 390) && entry.name === "agents") {
          const opened = await openDialogs(page);
          if (opened) {
            const dialogGeo = await page.evaluate(ASSERT_SCRIPT);
            record.dialog = dialogGeo;
            await page.screenshot({ path: join(args.out, entry.name + "-dialog-" + width + "-" + theme + ".png"), fullPage: false });
            shots.push(entry.name + "-dialog-" + width + "-" + theme + ".png");
          }
        }
        // 下拉：共享信息分类/标签必须锚定触发器正下方、选项完整、勾选在右
        if ((width === 1280 || width === 390) && entry.name === "shared-info") {
          record.dropdown = [];
          const filterBtns = page.locator(".info-filter .cs-btn");
          const filterCount = await filterBtns.count();
          for (let i = 0; i < filterCount; i++) {
            await filterBtns.nth(i).click();
            await page.waitForTimeout(320);
            const geo = await page.evaluate((idx) => {
              const btn = document.querySelectorAll(".info-filter .cs-btn")[idx];
              const list = document.querySelector(".cs-list:not([hidden])");
              const select = document.querySelectorAll(".info-filter select")[idx];
              if (!btn || !list || !select) return { missing: true };
              const b = btn.getBoundingClientRect();
              const l = list.getBoundingClientRect();
              const selected = list.querySelector(".cs-opt.is-selected");
              const check = selected && selected.querySelector(".cs-check");
              const text = selected && selected.querySelector(".cs-opt-text");
              return {
                gap: Math.round(l.top - b.bottom),
                leftDiff: Math.round(l.left - b.left),
                options: list.querySelectorAll(".cs-opt").length,
                native: select.options.length,
                checkRight: !!(check && text && check.getBoundingClientRect().left > text.getBoundingClientRect().right - 1),
              };
            }, i);
            record.dropdown.push(geo);
            if (!args.onlyAssert && i === 0) {
              await page.screenshot({ path: join(args.out, entry.name + "-dropdown-" + width + "-" + theme + ".png"), fullPage: false });
              shots.push(entry.name + "-dropdown-" + width + "-" + theme + ".png");
            }
            await page.keyboard.press("Escape");
            await page.waitForTimeout(140);
          }
        }
        // 页签切换隔离：点共享文档后内容/筛选/添加/搜索占位必须全切到
        // 文档口径（shell 把操作区提升出 #page，切换不得按 page 子树查找），
        // 两页签都带语义图标，添加按钮为最短名词；点回共享信息不残留。
        if ((width === 1280 || width === 390) && entry.name === "shared-info") {
          const tabState = () => page.evaluate(() => {
            const q = (sel) => document.querySelector(sel);
            const vis = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
            return {
              tabs: [...document.querySelectorAll("[data-shared-tab]")].map((b) => ({
                t: b.textContent.trim(), sel: b.getAttribute("aria-selected"), icon: !!b.querySelector("svg"),
              })),
              infoPanel: vis(q("[data-info-panel]")), docsPanel: vis(q("[data-docs-panel]")),
              infoActions: vis(q("[data-info-actions]")), docsActions: vis(q("[data-docs-actions]")),
              placeholder: q("[data-info-search]")?.placeholder || "",
              docsCards: document.querySelectorAll("[data-docs-panel] .doc-item").length,
              addBtn: q("[data-info-actions] [data-new]")?.textContent.trim() || "",
              addIcon: !!q("[data-info-actions] [data-new] svg"),
            };
          });
          await page.click('[data-shared-tab="docs"]');
          await page.waitForTimeout(650);
          record.tabSwitch = { docs: await tabState() };
          if (!args.onlyAssert) {
            await page.screenshot({ path: join(args.out, "shared-docs-tab-selected-" + width + "-" + theme + ".png"), fullPage: true });
            shots.push("shared-docs-tab-selected-" + width + "-" + theme + ".png");
          }
          await page.click('[data-shared-tab="info"]');
          await page.waitForTimeout(450);
          record.tabSwitch.info = await tabState();
        }
        // 抽屉：390 打开侧栏
        if (!args.onlyAssert && width === 390 && entry.name === "overview") {
          await page.click("#menu-toggle").catch(() => {});
          await page.waitForTimeout(320);
          await page.screenshot({ path: join(args.out, "overview-drawer-" + width + "-" + theme + ".png"), fullPage: false });
          shots.push("overview-drawer-" + width + "-" + theme + ".png");
        }

        const issues = [];
        if (record.geo.overflowX > 1) issues.push("横向溢出 " + record.geo.overflowX + "px");
        for (const off of record.geo.offenders) issues.push("越界 " + off.selector + " +" + off.over + "px");
        for (const off of record.geo.leftOffenders) issues.push("左缘越界 " + off.selector + " -" + off.over + "px");
        for (const g of record.geo.groups)
          issues.push("不等高 " + g.selector + " " + g.heights.join("/") + " (差 " + g.diff + ")");
        for (const b of record.geo.buttonOverflow) if (b.truncation) issues.push("按钮文字截断无省略号 " + b.selector + " +" + b.over + "px");
        for (const c of record.geo.clippedText) issues.push("文本被裁 " + c.selector + " +" + c.over + "px");
        for (const t of record.geo.topbar || []) issues.push("顶栏" + t.kind + " [" + t.text + "] +" + t.over + "px");
        if (record.dialog) {
          if (record.dialog.overflowX > 1) issues.push("弹窗态横向溢出 " + record.dialog.overflowX + "px");
          for (const off of record.dialog.leftOffenders || []) issues.push("弹窗左缘越界 " + off.selector + " -" + off.over + "px");
          for (const m of record.dialog.menus) if (m.insideViewport === false) issues.push("弹窗越界 " + m.selector);
        }
        for (const d of record.dropdown || []) {
          if (d.missing) issues.push("下拉未打开");
          else {
            if (d.gap < 0 || d.gap > 12) issues.push("下拉脱离触发器 gap=" + d.gap + "px");
            if (Math.abs(d.leftDiff) > 2) issues.push("下拉左缘不对齐 leftDiff=" + d.leftDiff + "px");
            if (d.options !== d.native) issues.push("下拉选项不全 " + d.options + "/" + d.native);
            if (!d.checkRight) issues.push("下拉勾选不在右");
          }
        }
        if (record.tabSwitch) {
          const d = record.tabSwitch.docs, i = record.tabSwitch.info;
          if (d.tabs.some((t) => !t.icon)) issues.push("共享页签缺图标 " + JSON.stringify(d.tabs));
          if (!d.docsPanel || d.infoPanel) issues.push("切共享文档后面板未切换");
          if (!d.docsActions || d.infoActions) issues.push("切共享文档后操作区未切换（筛选/添加残留）");
          if (d.placeholder !== "搜索文档") issues.push("切共享文档后搜索占位未切换：" + d.placeholder);
          if (!d.docsCards) issues.push("切共享文档后无文档卡片");
          if (!i.infoPanel || i.docsPanel || !i.infoActions || i.docsActions) issues.push("切回共享信息后残留文档态");
          if (i.placeholder === "搜索文档") issues.push("切回共享信息后搜索占位残留");
          if (i.addBtn !== "添加" || !i.addIcon) issues.push("添加按钮未收至最短名词或缺图标：" + i.addBtn);
        }
        if (record.errors.length) issues.push("脚本错误 " + record.errors.join(" | ").slice(0, 160));
        if (issues.length) problems.push({ ...record, issues, geo: undefined, dialog: record.dialog ? { menus: record.dialog.menus, overflowX: record.dialog.overflowX, offenders: record.dialog.offenders, leftOffenders: record.dialog.leftOffenders } : undefined });

        // 断言失败的整页几何留着排查
        for (const g of record.geo.groups) {
          if (g.diff > 8) problems.push({ page: entry.name, width, theme, issues: ["等高大差 " + g.selector + " " + g.heights.join("/")], detail: g });
        }
      }
      await context.close();
    }
  }

  await browser.close();
  const report = {
    generatedAt: new Date(NOW).toISOString(),
    base,
    widths: args.widths,
    themes: args.themes,
    pages: selected.map((p) => p.name),
    shots,
    problems,
  };
  const jsonPath = join(args.out, "problems.json");
  await writeFile(jsonPath, JSON.stringify(report, null, 2));
  console.log("\n页面 " + selected.length + " 个 × 宽度 " + args.widths.join("/") + " × 主题 " + args.themes.join("/"));
  console.log("截图 " + shots.length + " 张：" + args.out);
  console.log("问题 " + problems.length + " 条 —— " + jsonPath);
  for (const p of problems.slice(0, 60)) {
    console.log("  [" + p.page + " " + p.width + " " + p.theme + "] " + p.issues.join("; "));
  }
  if (args.keepOpen) {
    console.log("服务地址 " + base + "（Ctrl-C 退出）");
    await new Promise(() => {});
  }
  server.close();
  if (problems.length && process.argv.includes("--fail-on-problem")) process.exit(1);
}

// 供浮层脚本复用：同一份 mock 服务 + 页面清单 + 主题预置。
export { startServer, PAGES, seedFor, resolveCore };

// 只在直接运行时跑全站覆盖；被 import 时不要把整套截图/断言带着跑一遍。
const invokedDirectly = process.argv[1] && process.argv[1].endsWith("layout-harness.mjs");
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
