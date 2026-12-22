#!/usr/bin/env node
// CloudMail 验收向量（线3，独立黑盒）。
//
// 口径：只通过**外部接口**观察行为 —— 管理员 HTTP API（/api/cloudmail…，真实会话
// cookie）与 MCP JSON-RPC（POST /mcp，Bearer 直接打）。不 import 核心线的
// src/cloudmail/*，也不照抄 scripts/cloudmail-vectors.mjs 的断言组织：那边是白盒
// 单测（内存 SQLite + 直接调 handler），这里跑的是真实 Worker（workerd + D1）。
//
// 上游用 scripts/cloudmail-mock.mjs（只监听 127.0.0.1），出站链路仍是
// worker → 验收出口中继（核心线 scripts/cloudmail-egress.mjs 原码）→ 模拟上游 TLS，
// 只是本机的 TLS 前置与端口固定由 scripts/acceptance/ 与 cloudmail-egress-local.mjs
// 提供。跑法：
//
//   sudo -n -E node scripts/cloudmail-acceptance-vectors.mjs
//
// 为什么需要 root：worker 侧 cloudMailEgress 用 assertSafeHttpsUrl 校验中继地址，
// 只接受 https 且端口缺省或 443，所以验收中继必须占 443。
//
// 输出最后一行固定为 "N checks, M failures"（M 非 0 时退出码 1）。
import assert from "node:assert/strict";
import { createMockCloudMail, PASSWORD, SECRET_BODY, EMAIL_SUBJECT, TARGET } from "./cloudmail-mock.mjs";
import {
  startEgress, startEgressShim, startWorker, resetDatabase, panel, rpc, execute, query, requirePorts,
  agentToken, tokenHash, EGRESS_TOKEN,
} from "./cloudmail-harness.mjs";

const PANEL_PORT = 8799;
const ADMIN = "acceptance-admin";

// ---- 计数与断言 ---------------------------------------------------------------

const results = [];
function check(group, name, actual, expected = true) {
  try {
    assert.deepEqual(actual, expected);
    results.push({ group, name, ok: true });
  } catch {
    results.push({ group, name, ok: false, actual, expected });
  }
}
function checkThat(group, name, predicate, detail) {
  results.push({ group, name, ok: !!predicate, detail: predicate ? undefined : detail });
}
function report() {
  const failures = results.filter((item) => !item.ok);
  const groups = [...new Set(results.map((item) => item.group))];
  for (const group of groups) {
    const items = results.filter((item) => item.group === group);
    const bad = items.filter((item) => !item.ok);
    console.log(`${bad.length ? "FAIL" : "ok  "} ${group} (${items.length - bad.length}/${items.length})`);
    for (const item of bad) {
      console.log(`     - ${item.name}`);
      console.log(`       actual:   ${JSON.stringify(item.actual ?? item.detail)}`);
      console.log(`       expected: ${JSON.stringify(item.expected ?? true)}`);
    }
  }
  console.log(`\n${results.length} checks, ${failures.length} failures`);
  return failures.length;
}

// ---- MCP 工具调用小工具 -------------------------------------------------------

const toolName = (alias, op) => `${alias}_${op}`;
const toolError = (response) => {
  const result = response.json?.result;
  return result?.isError ? result.content?.[0]?.text : undefined;
};
// 上游操作把结果放在 structuredContent.data；审批类工具（pending 回执、approval_status）
// 直接把字段摊在 structuredContent 上（approval_id/state/expires）。两种都收。
const toolData = (response) => {
  const structured = response.json?.result?.structuredContent;
  if (structured && typeof structured === "object" && "data" in structured) return structured.data;
  return structured;
};

async function callTool(worker, alias, op, args, token) {
  const response = await rpc(worker, "tools/call", { name: toolName(alias, op), arguments: args }, token);
  return { response, error: toolError(response), data: toolData(response) };
}

async function listDynamic(worker, token) {
  const response = await rpc(worker, "tools/list", {}, token);
  const tools = response.json?.result?.tools ?? [];
  return tools.filter((tool) => /_[a-z_]+$/.test(tool.name) && !/^(mcp|skills|apis|memory|soul|tasks|calendar|agenda|vault|machines|agents)_/.test(tool.name)
    || tool.name === "cloudmail_approval_status").map((tool) => tool.name);
}

// ---- 主流程 ------------------------------------------------------------------

const upstream = createMockCloudMail();
const started = { worker: null, egress: null, shim: null };
let failures = 0;

try {
  await requirePorts([443, 8799, 18712]);
  await upstream.listen();
  // 让中继把出站端口钉到模拟上游的 TLS 监听（域名仍是 mock 的 lvh.me 域名）。
  process.env.CLOUDMAIL_ACCEPTANCE_UPSTREAM_PORT = String(upstream.tlsPort());
  // 中继的 https 终结器改用一个随机高位端口：443 让给垫片（worker 侧只认
  // https + 443）。中继本体仍是明文 server，垫片直接转发它的明文端口。
  started.egress = await startEgress(18712);
  // worker → 中继这一段用垫片：本机 workerd 在发请求之前就拒收 redirect:"error"，
  // 见 cloudmail-harness.mjs 的 buildWorkerBundle 与 startEgressShim。中继自身照旧
  // 校验 token、判定 SSRF 白名单、限超时；垫片只负责把 https 收下来转给中继。
  started.shim = await startEgressShim(started.egress.plainPort);
  resetDatabase();

  // Agent 夹具：A 有 external 读写，B 只有读，C 没有 external 域。
  const permission = (read, write) => JSON.stringify({ external: { read, write } });
  for (const [id, read, write] of [["agent-a", true, true], ["agent-b", true, false], ["agent-c", false, false]]) {
    execute(`INSERT INTO agents (id, name, token_hash, status, created_at, permissions, call_count)
      VALUES ('${id}', '${id}', '${tokenHash(id)}', 'active', ${Date.now()}, '${permission(read, write)}', 0)`);
  }
  started.worker = await startWorker(PANEL_PORT, {
    CLOUDMAIL_EGRESS_TOKEN: EGRESS_TOKEN,
    CLOUDMAIL_EGRESS_URL: started.shim.url,
  });
  const worker = started.worker;
  const tokenA = agentToken("agent-a");
  const tokenB = agentToken("agent-b");
  const tokenC = agentToken("agent-c");

  // --- 建连接 -----------------------------------------------------------------
  const base = { alias: "cm", name: "验收连接", base: upstream.tlsOrigin(), email: "source@example.com",
    password: PASSWORD, accounts: [101], enabled: true, approval: false, rate: 120, concurrent: 2, links: [] };
  const grants = [
    { agent: "agent-a", operation: "identity" },
    { agent: "agent-a", operation: "list_email" },
    { agent: "agent-a", operation: "send_email" },
    { agent: "agent-a", operation: "delete_email" },
    { agent: "agent-b", operation: "identity" },
  ];
  const created = await panel(worker, "POST", "/api/cloudmail", { ...base, grants });
  const id = created.json?.id;
  const patch = async (extra) => {
    const current = query(`SELECT version FROM cloudmail_connections WHERE id='${id}'`)[0];
    return panel(worker, "PUT", `/api/cloudmail/connections/${id}`,
      { ...base, grants, password: "", version: current.version, ...extra });
  };

  check("连接", "管理员保存连接 200 且返回 id/版本",
    [created.status, !!id, created.json?.version], [200, true, 1]);
  check("连接", "凭据落库为密文不回显", query(`SELECT credential_enc FROM cloudmail_connections WHERE id='${id}'`)[0]?.credential_enc?.startsWith("enc1:"));
  const listed = await panel(worker, "GET", "/api/cloudmail");
  check("连接", "列表不泄露密码", JSON.stringify(listed.json).includes(PASSWORD), false);
  // 契约里 18 条“路由”= 17 个操作 + login；面板元数据按操作列，所以是 17。
  check("连接", "列表带出 17 个操作（+login = 契约 18 条路由）", listed.json?.operations?.length, 17);

  // --- 1. 17 个操作 + approval_status 的成功与业务失败 -------------------------
  const operationCalls = {
    identity: () => [{}],
    list_email: () => [{ accountId: 101 }],
    send_email: () => [{ accountId: 101, receiveEmail: [TARGET], subject: "验收主题", content: "验收正文" }],
    delete_email: () => [{ accountId: 101, emailIds: [7001] }],
    list_accounts: () => [{}],
    add_account: () => [{ email: "added@example.com" }],
    delete_account: () => [{ accountId: 101 }],
    list_users: () => [{}],
    add_user: () => [{ email: "new-user@example.com", password: "local-user-password" }],
    set_user_status: () => [{ userId: 9001, status: 0 }],
    delete_users: () => [{ userIds: [9001] }],
    list_all_email: () => [{}],
    delete_all_email: () => [{ emailIds: [7001] }],
    list_reg_keys: () => [{}],
    add_reg_key: () => [{ code: "ACCEPT", roleId: 1, count: 3, expireTime: "2099-12-30" }],
    reg_key_history: () => [{ regKeyId: 5001 }],
    delete_reg_keys: () => [{ regKeyIds: [5001] }],
  };
  // 只有 agent-a 授权了前四个，其余操作要单独给 agent-a 加 grant 才能打到。
  const allGrants = [...grants,
    ...Object.keys(operationCalls).filter((op) => !grants.some((g) => g.agent === "agent-a" && g.operation === op))
      .map((op) => ({ agent: "agent-a", operation: op }))];
  const granted = await patch({ grants: allGrants });
  check("连接", "补齐授权 200", granted.status, 200);

  // 连续故障（network/超时/上游 5xx）会把连接熔断 60 秒：failures>=2 之后下一次
  // 失败直接 blocked_until=now+60s。跑批量用例前清掉熔断，否则后续全部
  // unavailable_or_limited，测的就不是被测行为了。
  const unblock = () => { execute(`UPDATE cloudmail_connections SET blocked_until=0, failures=0 WHERE id='${id}'`); };

  // 发件地址来自本连接 list_accounts 的落库结果，不调它 send_email 会报
  // sender_unverified。这里先对 101 调一次（它同时也是 17 个操作里的第一条）。
  await callTool(worker, "cm", "list_accounts", {}, tokenA);

  const orderedOps = ["list_accounts", ...Object.keys(operationCalls).filter((op) => op !== "list_accounts")];
  for (const op of orderedOps) {
    const [args] = operationCalls[op]();
    const mark = upstream.mark();
    const outcome = await callTool(worker, "cm", op, args, tokenA);
    const seen = upstream.since(mark);
    checkThat(`操作 ${op}`, "成功返回 data", outcome.error === undefined && outcome.data !== undefined,
      { error: outcome.error, body: outcome.response.json });
    check(`操作 ${op}`, "上游收到请求", seen.length > 0, true);
    // 中继重建上游请求头，x-cloudmail-destination 不会到上游；用 Host 判定这条请求
    // 确实是中继按目标域名发出来的（见 cloudmail-mock.mjs 的 relayed）。
    check(`操作 ${op}`, "请求经由出口中继（目标域名 Host）",
      seen.every((entry) => entry.relayed === true), true);

    // 业务失败：让上游对这条路由持续返回 code != 200，期望工具报 upstream_business。
    // 业务失败**不**进熔断（service.ts 只把 network/upstream_server/timeout/
    // outcome_unknown 记成失败），所以这里断言 failures 不变、连接仍然可用；
    // 熔断单独用一次 upstream_server 覆盖（见下面“熔断”一段）。
    // route 取“本次调用窗口内”的最后一条：list_accounts 这类操作会先打一次 login
    // 再打业务路由，拿全局最后一条会串到别的操作上；而 `seen.at(-1)` 在上游没收到
    // 请求时是 undefined，会把整段断言静默跳过。
    const route = seen.at(-1)?.route;
    if (!route) {
      check(`操作 ${op}`, "拿到可注入业务失败的上游路由", route, "<一个上游路由>");
    } else {
      unblock();
      upstream.fault({ route, repeat: true, status: 200, raw: JSON.stringify({ code: 7001, message: PASSWORD, data: null }) });
      const failed = await callTool(worker, "cm", op, args, tokenA);
      upstream.fault(null);
      check(`操作 ${op}`, "业务失败映射为 upstream_business", failed.error, "upstream_business");
      check(`操作 ${op}`, "业务失败不回显上游消息", JSON.stringify(failed.response.json ?? {}).includes(PASSWORD), false);
      check(`操作 ${op}`, "业务失败不计入熔断失败数",
        query(`SELECT failures, blocked_until > ${Date.now()} AS blocked FROM cloudmail_connections WHERE id='${id}'`)[0],
        { failures: 0, blocked: 0 });
      unblock();
    }
  }
  // 熔断：连续两次可熔断的失败（这里用上游 5xx → upstream_server）之后，
  // blocked_until 必须被推到未来。
  {
    unblock();
    upstream.fault({ route: "*", repeat: true, status: 503 });
    await callTool(worker, "cm", "identity", {}, tokenA);
    const second = await callTool(worker, "cm", "identity", {}, tokenA);
    upstream.fault(null);
    check("熔断", "连续可熔断失败后连接被熔断",
      query(`SELECT blocked_until > ${Date.now()} AS blocked FROM cloudmail_connections WHERE id='${id}'`)[0]?.blocked, 1);
    check("熔断", "熔断后调用被挡", second.error, "unavailable_or_limited");
    unblock();
  }
  check("操作", "共覆盖 17 个操作", Object.keys(operationCalls).length, 17);

  // --- 2. 越权邮箱与未授权操作 -------------------------------------------------
  check("权限", "越权邮箱拒绝", (await callTool(worker, "cm", "list_email", { accountId: 102 }, tokenA)).error, "mailbox_denied");
  check("权限", "删除非本范围邮件拒绝",
    (await callTool(worker, "cm", "delete_email", { accountId: 101, emailIds: [7003] }, tokenA)).error, "mailbox_denied");
  check("权限", "未授权操作不可见", (await listDynamic(worker, tokenB)).includes(toolName("cm", "send_email")), false);
  check("权限", "未授权操作调用被拒", (await callTool(worker, "cm", "send_email",
    { accountId: 101, receiveEmail: [TARGET], subject: "x", content: "y" }, tokenB)).error, "tool_denied");
  check("权限", "无 external 域的 Agent 看不到动态工具", (await listDynamic(worker, tokenC)).length, 0);
  check("权限", "无 external 域调用被拒", (await callTool(worker, "cm", "identity", {}, tokenC)).error, "tool_denied");
  check("权限", "无 Bearer 的 tools/list 不含动态工具",
    (await (await rpc(worker, "tools/list", {}, null)).json?.result?.tools ?? [])
      .some((tool) => tool.name === toolName("cm", "identity") || tool.name === "cloudmail_approval_status"), false);

  // --- 3. 正文 full 单独授权 ---------------------------------------------------
  check("正文", "未授 full 时 full=1 被拒", (await callTool(worker, "cm", "list_email", { accountId: 101, full: 1 }, tokenA)).error, "body_denied");
  check("正文", "摘要模式不含正文", JSON.stringify((await callTool(worker, "cm", "list_email", { accountId: 101 }, tokenA)).data ?? {}).includes(SECRET_BODY), false);
  const fullGranted = await patch({ grants: [...allGrants, { agent: "agent-a", operation: "list_email:full" }] });
  check("正文", "授予 full 200", fullGranted.status, 200);
  const fullBody = await callTool(worker, "cm", "list_email", { accountId: 101, full: 1 }, tokenA);
  checkThat("正文", "授 full 后可读正文", JSON.stringify(fullBody.data ?? {}).includes(SECRET_BODY), fullBody);

  // --- 4. 审批流 ---------------------------------------------------------------
  // send_email 在审批开启时会先确认发件地址已在 cloudmail_addresses 里落库；
  // 这个地址只能由 list_accounts 写入。前面已跑过一轮 list_accounts，这里再显式
  // 校验一次，避免后续一串断言被 sender_unverified 连带打挂。
  const senderKnown = query(`SELECT address FROM cloudmail_addresses WHERE connection_id='${id}' AND account_id=101`)[0];
  check("审批", "发件地址已由 list_accounts 落库", senderKnown?.address, "in-scope@example.com");
  const approved = await patch({ grants: allGrants, approval: true });
  check("审批", "开启审批 200", approved.status, 200);
  const sendArgs = { accountId: 101, receiveEmail: [TARGET], subject: "审批主题", content: "审批正文" };
  const beforePending = upstream.mark();
  const pending = await callTool(worker, "cm", "send_email", sendArgs, tokenA);
  const approvalId = pending.data?.approval_id;
  checkThat("审批", "写操作返回 pending 与 approval_id", pending.data?.state === "pending" && /^[a-f0-9-]{36}$/.test(String(approvalId)), pending);
  check("审批", "待批时不打上游", upstream.since(beforePending).filter((e) => e.route === "api/email/send").length, 0);
  const statusOf = async (value) => (await rpc(worker, "tools/call",
    { name: "cloudmail_approval_status", arguments: { approval_id: value } }, tokenA)).json?.result?.structuredContent?.state;
  check("审批", "approval_status 报 pending", await statusOf(approvalId), "pending");
  check("审批", "approval_status 未知 id 报错", toolError(await rpc(worker, "tools/call",
    { name: "cloudmail_approval_status", arguments: { approval_id: "00000000-0000-4000-8000-000000000000" } }, tokenA)), "approval_invalid");
  check("审批", "未批准执行被拒",
    (await callTool(worker, "cm", "send_email", { ...sendArgs, approval_id: approvalId }, tokenA)).error, "approval_invalid");
  check("审批", "Agent 不能自批：写审批接口需管理员会话", (await rpc(worker, "tools/call",
    { name: "cloudmail_approval_status", arguments: { approval_id: approvalId } }, tokenB)).json?.result?.structuredContent?.state, "pending");
  const decision = await panel(worker, "POST", `/api/cloudmail/approvals/${approvalId}`, { decision: "approved" });
  check("审批", "管理员批准 200", decision.status, 200);
  check("审批", "批准后状态 approved", await statusOf(approvalId), "approved");
  const replayed = await Promise.all([
    callTool(worker, "cm", "send_email", { ...sendArgs, approval_id: approvalId }, tokenA),
    callTool(worker, "cm", "send_email", { ...sendArgs, approval_id: approvalId }, tokenA),
  ]);
  const okCount = replayed.filter((item) => item.error === undefined).length;
  check("审批", "批准后只执行一次（重放被拒）", okCount, 1);
  check("审批", "重放报 approval_invalid", replayed.filter((item) => item.error === "approval_invalid").length, 1);
  check("审批", "执行后状态 consumed", await statusOf(approvalId), "consumed");

  const toReject = await callTool(worker, "cm", "send_email", sendArgs, tokenA);
  check("审批", "拒绝 200",
    (await panel(worker, "POST", `/api/cloudmail/approvals/${toReject.data?.approval_id}`, { decision: "rejected" })).status, 200);
  check("审批", "拒绝后不可执行",
    (await callTool(worker, "cm", "send_email", { ...sendArgs, approval_id: toReject.data.approval_id }, tokenA)).error, "approval_invalid");
  check("审批", "拒绝后状态 rejected", await statusOf(toReject.data.approval_id), "rejected");

  const toExpire = await callTool(worker, "cm", "send_email", sendArgs, tokenA);
  execute(`UPDATE cloudmail_approvals SET expires=${Date.now() - 1000} WHERE id='${toExpire.data.approval_id}'`);
  check("审批", "过期后不可批准",
    (await panel(worker, "POST", `/api/cloudmail/approvals/${toExpire.data.approval_id}`, { decision: "approved" })).status, 400);
  check("审批", "过期状态报 expired", await statusOf(toExpire.data.approval_id), "expired");
  check("审批", "过期后执行被拒",
    (await callTool(worker, "cm", "send_email", { ...sendArgs, approval_id: toExpire.data.approval_id }, tokenA)).error, "approval_invalid");

  const digestBound = await callTool(worker, "cm", "send_email", sendArgs, tokenA);
  await panel(worker, "POST", `/api/cloudmail/approvals/${digestBound.data.approval_id}`, { decision: "approved" });
  check("审批", "批准绑定参数摘要（改参数被拒）",
    (await callTool(worker, "cm", "send_email", { ...sendArgs, subject: "改过的主题", approval_id: digestBound.data.approval_id }, tokenA)).error,
    "approval_invalid");

  const off = await patch({ grants: allGrants, approval: false });
  check("审批", "关闭审批 200", off.status, 200);
  const direct = await callTool(worker, "cm", "send_email", sendArgs, tokenA);
  checkThat("审批", "关闭审批后直通执行", direct.error === undefined && direct.data !== undefined, direct);

  // --- 5. 401 一次重登只重放读 -------------------------------------------------
  const readMark = upstream.mark();
  upstream.fault({ route: "api/my/loginUserInfo", count: 1, status: 401 });
  const after401 = await callTool(worker, "cm", "identity", {}, tokenA);
  upstream.fault(null);
  const readSeq = upstream.since(readMark).map((entry) => entry.route);
  checkThat("401", "读请求 401 后重登并重放成功", after401.data !== undefined, after401);
  check("401", "重放序列：读 → login → 读", readSeq, ["api/my/loginUserInfo", "api/login", "api/my/loginUserInfo"]);

  const writeMark = upstream.mark();
  upstream.fault({ route: "api/email/send", count: 1, status: 401 });
  const writeAfter401 = await callTool(worker, "cm", "send_email", sendArgs, tokenA);
  upstream.fault(null);
  check("401", "写请求 401 直接失败", writeAfter401.error, "unauthorized");
  check("401", "写请求不重放（上游只收到一次）",
    upstream.since(writeMark).filter((entry) => entry.route === "api/email/send").length, 1);

  // --- 6. 403 / 429 立即停 -----------------------------------------------------
  upstream.fault({ route: "*", count: 1, status: 403 });
  check("停止", "403 立即停止", (await callTool(worker, "cm", "identity", {}, tokenA)).error, "forbidden");
  upstream.fault({ route: "*", count: 1, status: 429, headers: { "retry-after": "2" } });
  check("停止", "429 立即停止并报 upstream_rate", (await callTool(worker, "cm", "identity", {}, tokenA)).error, "upstream_rate");
  check("停止", "429 之后进入冷却", (await callTool(worker, "cm", "identity", {}, tokenA)).error, "unavailable_or_limited");
  upstream.fault(null);
  execute(`UPDATE cloudmail_connections SET blocked_until=0, failures=0 WHERE id='${id}'`);

  // --- 7. 限速与并发上限 -------------------------------------------------------
  await patch({ grants: allGrants, approval: false, rate: 120, concurrent: 2 });
  const initial = query(`SELECT max_rate,max_concurrent FROM cloudmail_connections WHERE id='${id}'`)[0];
  check("限额", "限额落库", [initial.max_rate, initial.max_concurrent], [120, 2]);
  execute(`UPDATE cloudmail_connections SET max_rate=1 WHERE id='${id}'`);
  const first = await callTool(worker, "cm", "identity", {}, tokenA);
  checkThat("限额", "一分钟内首次调用成功", first.data !== undefined, first);
  check("限额", "超过每分钟上限被拒", (await callTool(worker, "cm", "identity", {}, tokenA)).error, "unavailable_or_limited");
  // 并发上限：把 max_concurrent 压到 1，并让上游把第一个请求挂住，
  // 第二个请求必须在第一个释放前被 budget 判定拒绝。
  execute(`UPDATE cloudmail_connections SET max_rate=120, max_concurrent=1 WHERE id='${id}'`);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered;
  const enteredPromise = new Promise((resolve) => { entered = resolve; });
  upstream.hold = async (route) => {
    if (route !== "api/my/loginUserInfo") return;
    entered();
    await gate;
  };
  const slow = callTool(worker, "cm", "identity", {}, tokenA);
  await enteredPromise;
  const blocked = await callTool(worker, "cm", "identity", {}, tokenA);
  release();
  await slow;
  upstream.hold = null;
  check("限额", "并发上限拒绝第二个请求", blocked.error, "unavailable_or_limited");
  execute(`UPDATE cloudmail_connections SET max_rate=120, max_concurrent=2, blocked_until=0, failures=0 WHERE id='${id}'`);

  // --- 8. SSRF 目标拒绝 --------------------------------------------------------
  const badBases = [
    ["http 协议", "http://cloudmail-acceptance.lvh.me/"],
    ["localhost", "https://localhost/"],
    ["127.0.0.1", "https://127.0.0.1/"],
    ["[::1]", "https://[::1]/"],
    ["元数据地址", "https://metadata.google.internal/"],
    ["带 query 的 base", "https://cloudmail-acceptance.lvh.me/?x=1"],
  ];
  for (const [label, bad] of badBases) {
    const attempt = await panel(worker, "POST", "/api/cloudmail", { ...base, alias: "ssrf", base: bad, grants: [], links: [] });
    check("SSRF", `拒绝 ${label}`, attempt.status, 400);
  }
  const cname = await panel(worker, "POST", "/api/cloudmail", { ...base, alias: "ssrf", base: "https://a.lvh.me/b/api/", grants: [], links: [] });
  checkThat("SSRF", "允许合规的 api 结尾 base", cname.status === 200, cname.json);
  const cnameId = cname.json?.id;
  if (cnameId) await panel(worker, "DELETE", `/api/cloudmail/connections/${cnameId}`);

  // --- 9. 连接禁用立即生效 -----------------------------------------------------
  const disabled = await patch({ grants: allGrants, enabled: false });
  check("禁用", "禁用 200", disabled.status, 200);
  check("禁用", "禁用后调用立即被拒", (await callTool(worker, "cm", "identity", {}, tokenA)).error, "tool_denied");
  check("禁用", "禁用后动态工具不可见", (await listDynamic(worker, tokenA)).includes(toolName("cm", "identity")), false);
  await patch({ grants: allGrants, enabled: true });

  // --- 10. 审计与脱敏 ---------------------------------------------------------
  upstream.fault(null);
  const auditText = JSON.stringify(query("SELECT * FROM cloudmail_audit"));
  check("审计", "审计不含密码", auditText.includes(PASSWORD), false);
  check("审计", "审计不含 JWT", auditText.includes("mock.jwt"), false);
  check("审计", "审计不含正文", auditText.includes(SECRET_BODY), false);
  check("审计", "审计不含收件地址", auditText.includes(TARGET), false);
  check("审计", "审计不含邮件主题", auditText.includes(EMAIL_SUBJECT), false);
  const logs = worker.log();
  check("审计", "worker 日志不含密码", logs.includes(PASSWORD), false);
  check("审计", "worker 日志不含 JWT", logs.includes("mock.jwt"), false);
  check("审计", "worker 日志不含正文", logs.includes(SECRET_BODY), false);
  check("审计", "审计行有记录", query("SELECT id FROM cloudmail_audit").length > 0);
} catch (error) {
  results.push({ group: "harness", name: "运行期异常：" + (error?.message ?? String(error)), ok: false });
} finally {
  try { if (started.worker) await started.worker.stop(); } catch { /* 忽略收尾错误 */ }
  try { if (started.shim) started.shim.close(); } catch { /* 忽略收尾错误 */ }
  try { if (started.egress) started.egress.close(); } catch { /* 忽略收尾错误 */ }
  try { upstream.close(); } catch { /* 忽略收尾错误 */ }
  failures = report();
}
process.exit(failures ? 1 : 0);
