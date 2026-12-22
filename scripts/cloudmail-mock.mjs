// CloudMail 上游模拟服务端（验收线自用，只跑在 127.0.0.1，绝不打真实实例）。
//
// 它只做两件事：把契约里 18 条路由按 CloudMail 的响应形状答回来
// （{code,message,data}，业务失败用非 200 的 code），并让验收脚本可以注入
// 传输层故障（401/403/429/5xx/超时/超长/坏 JSON/重定向）。所有请求都记进
// `requests`，验收断言靠它看“上游到底收到了什么、收到几次”。
//
// 响应字段刻意比契约要求的多、且掺了敏感值（password/token/正文/收件人），
// 用来检查核心线的投影与脱敏是否真的在做事。
import { createServer } from "node:http";
import { createServer as httpsCreateServer } from "node:https";
import { connect as require_net } from "node:net";

import { leafFor, MOCK_HOST } from "./cloudmail-ca.mjs";

export { MOCK_HOST };

export const PASSWORD = "mock-mail-password-9f3c1a";
export const TARGET = "mock-target@example.com";
export const SECRET_BODY = "mock-secret-body-content-2b71";
export const EMAIL_SUBJECT = "mock-subject-5dc9";
export const JWT = "mock.jwt.header.payload.signature";

// 与契约“operation → 上游路由”表一一对应，验收脚本据此核对方法/路径。
export const ROUTES = {
  login: ["POST", "login"],
  identity: ["GET", "my/loginUserInfo"],
  list_email: ["GET", "email/list"],
  send_email: ["POST", "email/send"],
  delete_email: ["DELETE", "email/delete"],
  list_accounts: ["GET", "account/list"],
  add_account: ["POST", "account/add"],
  delete_account: ["DELETE", "account/delete"],
  list_users: ["GET", "user/list"],
  add_user: ["POST", "user/add"],
  set_user_status: ["PUT", "user/setStatus"],
  delete_users: ["DELETE", "user/delete"],
  list_all_email: ["GET", "allEmail/list"],
  delete_all_email: ["DELETE", "allEmail/delete"],
  list_reg_keys: ["GET", "regKey/list"],
  add_reg_key: ["POST", "regKey/add"],
  reg_key_history: ["GET", "regKey/history"],
  delete_reg_keys: ["DELETE", "regKey/delete"],
};

// 只有标了 auth 的路由才要求 Authorization 裸 token（login 自己不要）。
const NO_AUTH = new Set(["login"]);

const ACCOUNTS = [
  { accountId: 101, email: "in-scope@example.com", name: "范围内邮局", userId: 1, sort: 0, allReceive: 1, isDel: 0, createTime: "2026-01-02 03:04:05" },
  { accountId: 102, email: "out-of-scope@example.com", name: "范围外邮局", userId: 2, sort: 1, allReceive: 1, isDel: 0, createTime: "2026-01-03 03:04:05" },
];

const MAILS = [
  { emailId: 7001, accountId: 101, text: SECRET_BODY, subject: EMAIL_SUBJECT, toEmail: TARGET, userEmail: "in-scope@example.com", accountEmail: "in-scope@example.com", type: 0, isDel: 0 },
  { emailId: 7002, accountId: 101, text: SECRET_BODY + "-two", subject: EMAIL_SUBJECT + "-two", toEmail: TARGET, userEmail: "in-scope@example.com", accountEmail: "in-scope@example.com", type: 0, isDel: 0 },
  { emailId: 7003, accountId: 102, text: SECRET_BODY + "-three", subject: EMAIL_SUBJECT + "-three", toEmail: TARGET, userEmail: "out-of-scope@example.com", accountEmail: "out-of-scope@example.com", type: 0, isDel: 0 },
  { emailId: 7004, accountId: 101, text: SECRET_BODY + "-four", subject: EMAIL_SUBJECT + "-four", toEmail: TARGET, userEmail: "in-scope@example.com", accountEmail: "in-scope@example.com", type: 1, isDel: 0 },
];

const USERS = [
  { id: 9001, userId: 9001, email: "member@example.com", name: "成员", status: 1, isDel: 0, roleId: 1 },
  { id: 9002, userId: 9002, email: "member2@example.com", name: "成员二", status: 1, isDel: 0, roleId: 1 },
];

const REG_KEYS = [
  { id: 5001, regKeyId: 5001, code: "MOCK-CODE-5001", roleId: 1, roleName: "普通", userId: 0, count: 3, expireTime: "2099-12-30", createTime: "2026-01-01 00:00:00", createEmail: "admin@example.com" },
];

const ok = (data) => ({ code: 200, message: "ok", data });
const biz = (message = "mock-business-failure") => ({ code: 7001, message, data: null });

function readBody(req) {
  return new Promise((resolve) => {
    const parts = [];
    req.on("data", (part) => parts.push(part));
    req.on("end", () => resolve(Buffer.concat(parts)));
  });
}



export function createMockCloudMail({ host = "127.0.0.1", port = 0, tlsPort = 0 } = {}) {
  const state = {
    /** 每一次上游请求：{method, route, query, body, auth, at} */
    requests: [],
    /** 下一次（或持续）故障：{route|*, count, status, delayMs, raw, headers} */
    fault: null,
    /** login 被调用几次，用来数“重登录只发生一次”。 */
    logins: 0,
    /** 服务端自己有一份“已失效 token”，用来模拟 401 重登录。 */
    validToken: JWT,
    /**
     * 可选钩子：`hold(route)` 被 await，用来把某个上游请求挂住（并发上限断言）。
     * 默认 null，不影响正常路径。
     */
    hold: null,
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://" + host);
    // 契约允许两种 base 形状：`https://host/tenant/api/` 与 `https://host/api/`
    // （核心线的 cloudMailBase 会自己补 `/api`）。上游看到的分别是
    // `/tenant/api/<route>` 与 `/api/<route>`，这里都剥成裸 route。
    const route = url.pathname.replace(/^\/(?:[^/]+\/)?api\//, "");
    const raw = await readBody(req);
    let parsed = null;
    if (raw.length) {
      try { parsed = JSON.parse(raw.toString("utf8")); } catch { parsed = { unparsable: true }; }
    }
    const entry = {
      method: req.method, route, query: Object.fromEntries(url.searchParams), body: parsed,
      auth: req.headers.authorization ?? null, contentType: req.headers["content-type"] ?? null,
      // 验收只想知道“这条请求是不是经出口中继来的”。中继会**重建**上游请求头
      // （只留 accept/accept-encoding/authorization/content-*），所以
      // x-cloudmail-destination 不会出现在这里，不能拿它当证据。真正能证明的是
      // Host：中继按 URL 的 authority 发请求，于是上游看到的是它自己的域名，
      // 而不是中继或 worker 的。`relayed` 就是按这个判的。
      host: req.headers.host ?? null,
      relayed: (req.headers.host ?? "").split(":")[0] === MOCK_HOST,
      destination: req.headers["x-cloudmail-destination"] ?? null, at: Date.now(),
    };
    state.requests.push(entry);

    if (state.hold) await state.hold(route);

    const fault = state.fault;
    if (fault && (fault.route === "*" || fault.route === route)) {
      // repeat:true 表示故障一直生效，直到显式 fault(null) 清掉。需要连续两次
      // 同路由失败（先映射、再触发熔断）的用例靠它，count 那种计数会被同一次
      // 业务调用里的“401 重登录”把配额吃掉。
      if (!fault.repeat && fault.count != null) {
        fault.count -= 1;
        if (fault.count <= 0) state.fault = null;
      }
      if (fault.delayMs) await new Promise((resolve) => setTimeout(resolve, fault.delayMs));
      for (const [name, value] of Object.entries(fault.headers ?? {})) res.setHeader(name, value);
      if (fault.raw != null) {
        res.statusCode = fault.status ?? 200;
        res.end(fault.raw);
        return;
      }
      res.statusCode = fault.status ?? 500;
      res.end(JSON.stringify({ code: fault.status ?? 500, message: PASSWORD, data: { token: JWT } }));
      return;
    }

    const respond = (payload) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(payload));
    };

    const expected = Object.entries(ROUTES).find(([, [, path]]) => path === route);
    if (!expected) return respond({ code: 404, message: "no-such-route", data: null });
    const [name, [method]] = expected;
    if (method !== req.method) return respond({ code: 405, message: "method-mismatch", data: null });

    if (!NO_AUTH.has(name)) {
      if (!entry.auth) {
        res.statusCode = 401;
        return respond({ code: 401, message: "unauthorized", data: null });
      }
      if (entry.auth.startsWith("Bearer ")) return respond(biz("bare-token-required"));
      if (entry.auth !== state.validToken) {
        res.statusCode = 401;
        return respond({ code: 401, message: "unauthorized", data: null });
      }
    }

    switch (name) {
      case "login": {
        if (entry.body?.password !== PASSWORD || entry.body?.email !== "source@example.com") return respond(biz("bad-credentials"));
        state.logins += 1;
        return respond(ok({ token: state.validToken, email: "source@example.com", password: PASSWORD }));
      }
      case "identity":
        // 故意多给 token/password，验证核心线投影是否把它们剥掉。
        return respond(ok({ email: "source@example.com", name: "模拟管理员", roleId: 1, token: state.validToken, password: PASSWORD }));
      case "list_email": {
        const accountId = Number(entry.query.accountId);
        const page = Number(entry.query.emailId || 0);
        const rows = MAILS.filter((mail) => mail.accountId === accountId);
        const list = rows.slice(0, Number(entry.query.size || 50));
        const next = rows.length > list.length ? list.at(-1).emailId : 0;
        return respond(ok({ total: rows.length, nextEmailId: next, list, latestEmail: list[0] ?? null }));
      }
      case "send_email":
        if (!Array.isArray(entry.body?.receiveEmail) || !entry.body.receiveEmail.length) return respond(biz("empty-recipients"));
        return respond(ok({ emailId: 8001, accountId: entry.body.accountId, sendEmail: "source@example.com", status: 0 }));
      case "delete_email":
        if (!entry.query.emailIds) return respond(biz("missing-ids"));
        return respond(ok(null));
      case "list_accounts":
        return respond(ok(ACCOUNTS));
      case "add_account":
        return respond(ok({ accountId: 103, email: entry.body?.email, name: "", userId: 1, sort: 2, addVerifyOpen: 0 }));
      case "delete_account":
        return respond(ok(null));
      case "list_users":
        return respond(ok({ total: USERS.length, list: USERS }));
      case "add_user":
        return respond(ok({ userId: 9003, email: entry.body?.email }));
      case "set_user_status":
        return respond(ok(null));
      case "delete_users":
        if (!entry.query.userIds) return respond(biz("missing-ids"));
        return respond(ok(null));
      case "list_all_email":
        return respond(ok({ total: MAILS.length, list: MAILS }));
      case "delete_all_email":
        return respond(ok(null));
      case "list_reg_keys":
        return respond(ok(REG_KEYS));
      case "add_reg_key":
        return respond(ok({ regKeyId: 5002, code: entry.body?.code }));
      case "reg_key_history":
        if (!entry.query.regKeyId) return respond(biz("missing-reg-key"));
        return respond(ok([{ id: 1, email: "member@example.com", userEmail: "member@example.com", createTime: "2026-01-01 00:00:00", registerTime: "2026-01-02 00:00:00" }]));
      case "delete_reg_keys":
        return respond(ok(null));
      default:
        return respond(biz("unhandled"));
    }
  });

  // worker 出站会经过核心线的出口中继（scripts/cloudmail-egress.mjs）：中继自己再做
  // 一次 DNS 校验并钉地址、发真实 https 请求。所以这里除了明文 http 本体，还要有
  // 一张由验收自签 CA 签出的证书，让中继的 TLS 校验真能通过。
  const leaf = leafFor(MOCK_HOST);
  const tls = httpsCreateServer({ key: leaf.privateKey, cert: leaf.cert }, (req, res) => forward(req, res));
  const forward = (req, res) => {
    const port = server.address().port;
    const socket = require_net(port, host, () => {
      socket.write(`${req.method} ${req.url} HTTP/1.1\r\nhost: ${req.headers.host}\r\n`);
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i].toLowerCase();
        if (name !== "host") socket.write(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`);
      }
      socket.write("\r\n");
      req.pipe(socket);
      socket.pipe(res.socket);
    });
    socket.on("error", () => res.destroy());
  };
  return {
    state,
    /**
     * 起两个端点：明文 http（只给自测用）与 TLS（模拟上游）。
     *
     * TLS 端口默认随机，由验收脚本把它告诉出口中继（中继那侧的“钉端口”包装见
     * scripts/cloudmail-egress-local.mjs）：中继按契约只发 https://<host>/，域名
     * 决定 SNI 与证书校验，实际连接端口由验收指定，不需要 root、也不抢 443。
     */
    async listen() {
      await new Promise((resolve) => server.listen(port, host, resolve));
      await new Promise((resolve, reject) => {
        tls.once("error", reject);
        tls.listen(tlsPort, host, resolve);
      });
      return new URL("http://" + host + ":" + server.address().port + "/");
    },
    /** 只统计某个操作（方法+路径）收到几次。 */
    count(operation) {
      const [method, path] = ROUTES[operation];
      return state.requests.filter((entry) => entry.method === method && entry.route === path).length;
    },
    /** 取某个操作最近一次请求。 */
    last(operation) {
      const [method, path] = ROUTES[operation];
      return [...state.requests].reverse().find((entry) => entry.method === method && entry.route === path) ?? null;
    },
    mark() { return state.requests.length; },
    since(mark) { return state.requests.slice(mark); },
    reset() { state.requests.length = 0; state.fault = null; state.logins = 0; },
    fault(value) { state.fault = value == null ? null : { count: null, ...value }; return state.fault; },
    /** 上游根地址（无端口，中继只接受这种形状）。 */
    tlsOrigin() { return "https://" + MOCK_HOST + "/"; },
    /** TLS 实际监听端口（listen() 之前调用会抛错，避免误用 0）。 */
    tlsPort() { return tls.address().port; },
    close() {
      tls.closeAllConnections?.();
      tls.close();
      server.closeAllConnections?.();
      server.close();
    },
  };
}
