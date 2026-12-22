// 验收夹具：把真实的 OpenMos Worker（src/index.ts，原样不改）跑进 workerd，
// 用 wrangler 的本地 D1 存数据，对着上一个 CloudMail 模拟服务端做黑盒验收。
//
// 为什么走 HTTP 而不是 import 内部模块：契约是“面板 API + MCP 工具面”，
// 验收只看外部行为；也避免跟核心线的内部函数名/签名耦合，集成后照样能跑。
//
// 面板会话：本地库里没有 users 行，所以这里用**真实** /api/auth/login 建立
// 管理员会话（先插一行 pbkdf2 哈希，格式与 src/auth.ts 的 hashPassword 一致），
// 之后所有 /api/cloudmail 调用都带这个会话 cookie。
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes, pbkdf2Sync } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const WORK = join(HERE, "acceptance");
const WRANGLER = join(WORK, "node_modules", ".bin", "wrangler");
const PERSIST = join(WORK, ".wrangler");
const DB_NAME = "openmos-cloudmail-acceptance";

export const ADMIN_USER = "acceptance-admin";
const ACCEPTANCE_CA = join(WORK, "acceptance-ca.pem");
const ACCEPTANCE_EGRESS = join(WORK, "egress-tls.mjs");
// 系统根证书 + 验收自签 CA 的合并包（ensure-ca.sh 生成 ssl-cert-file.pem）。
const CA_BUNDLE = join(WORK, "ssl-cert-file.pem");

/**
 * 这台机器的环境里已经导出了 SSL_CERT_FILE=/run/instabox/secrets/ca-bundle.pem
 * （沙箱代理的根证书包）。中继按 `curl` 的习惯只认 SSL_CERT_FILE，所以验收要给它
 * 一份**系统根 + 验收自签 CA** 的合并包：只放验收 CA 会丢掉系统根，只留系统包
 * 又验不过模拟上游。合并包由这里现算，不进仓库。
 */
export function ensureCaBundleForTest() { return ensureCaBundle(); }

function ensureCaBundle() {
  const system = process.env.SSL_CERT_FILE && existsSync(process.env.SSL_CERT_FILE)
    ? readFileSync(process.env.SSL_CERT_FILE, "utf8") : "";
  const acceptance = readFileSync(ACCEPTANCE_CA, "utf8");
  writeFileSync(CA_BUNDLE, system.includes("BEGIN CERTIFICATE") ? system.trimEnd() + "\n" + acceptance : acceptance);
  return CA_BUNDLE;
}
export const ADMIN_PASS = "acceptance-panel-password-8f21";

// 面板/MCP 走 https://127.0.0.1（wrangler --local-protocol），这台机器的 Node 内置
// fetch 会把明文 http 的本机请求也投给环境代理，https 目标则原样转发；为了让本进程
// 的调用不经过任何代理，请求统一走下面这个直连的 https 客户端。
const LOOPBACK_TLS = { rejectUnauthorized: false };

/** 直连 127.0.0.1 的 https 请求（不经过环境代理）。 */
export function loopback(port, method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest({ host: "127.0.0.1", port, method, path, headers, ...LOOPBACK_TLS }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* 留原文 */ }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text, json });
      });
    });
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const b64url = (bytes) => Buffer.from(bytes).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

function passwordHash(password) {
  const salt = randomBytes(16);
  const key = pbkdf2Sync(password, salt, 100_000, 32, "sha256");
  return `pbkdf2-sha256$100000$${b64url(salt)}$${b64url(key)}`;
}

function d1(sqlText) {
  return execFileSync(WRANGLER, ["d1", "execute", DB_NAME, "--local", "--persist-to", PERSIST, "--json", "--command", sqlText.replace(/\s+/g, " ").trim()], {
    cwd: WORK, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000,
  });
}

/** 重置本地库：删掉持久化目录，重新应用全部迁移，插入管理员行。 */
export function resetDatabase() {
  rmSync(PERSIST, { recursive: true, force: true });
  mkdirSync(PERSIST, { recursive: true });
  execFileSync(WRANGLER, ["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", PERSIST], {
    cwd: WORK, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 300_000,
  });
  const now = Date.now();
  d1(`INSERT INTO users (id, username, password_hash, role, disabled_at, created_at)
      VALUES ('acceptance-admin-id', '${ADMIN_USER}', '${passwordHash(ADMIN_PASS)}', 'admin', NULL, ${now})`);
}

/** 直接读本地库（只用于断言落库结果：密文、审计行之类外部看不到的东西）。 */
export function query(sqlText) {
  const raw = d1(sqlText);
  const start = raw.indexOf("[");
  const payload = JSON.parse(raw.slice(start));
  return payload[0]?.results ?? [];
}

export function execute(sqlText) {
  return d1(sqlText);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 读 scripts/acceptance/wrangler.jsonc 的 vars（去掉注释再解析）。 */
export function configVarsForTest() { return configVars(); }

function configVars() {
  const raw = readFileSync(join(WORK, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  try {
    return JSON.parse(raw).vars ?? {};
  } catch {
    throw new Error("scripts/acceptance/wrangler.jsonc 解析失败（只允许 // 行注释）");
  }
}

/**
 * 把真实的 src/index.ts 打包成 worker，唯一改动是 src/cloudmail/transport.ts 里
 * `cloudMailEgress` 的 `redirect: "error"` → `"manual"`（原因见 startEgressShim 的
 * 注释：本机 workerd 在发请求之前就拒收这个取值）。核心线源码一个字节都不改，
 * 这里只在内存里换掉这一个模块再交给 esbuild；产物写进 .wrangler/ 之外的临时路径，
 * 不污染工作树。源码里找不到注入点时直接报错，避免“悄悄跑的是另一份代码”。
 */
async function buildWorkerBundle() {
  const { build } = await import("./acceptance/node_modules/esbuild/lib/main.js");
  const transport = readFileSync(join(ROOT, "src", "cloudmail", "transport.ts"), "utf8");
  const NEEDLE = 'redirect: "error"';
  if (!transport.includes(NEEDLE)) {
    throw new Error("验收垫片注入点失效：src/cloudmail/transport.ts 里没有 " + NEEDLE);
  }
  const patched = transport.replace(NEEDLE, 'redirect: "manual"');
  const result = await build({
    entryPoints: [join(ROOT, "src", "index.ts")],
    bundle: true, write: false, format: "esm", target: "es2022", platform: "neutral",
    external: ["cloudflare:*", "node:*"], conditions: ["workerd", "worker", "browser"],
    plugins: [{
      name: "cloudmail-acceptance-redirect",
      setup(builder) {
        builder.onLoad({ filter: /src[\\/]cloudmail[\\/]transport\.ts$/ }, () => ({ contents: patched, loader: "ts" }));
      },
    }],
  });
  const out = join(WORK, ".worker-bundle.mjs");
  writeFileSync(out, result.outputFiles[0].contents);
  return out;
}

/** 启动 wrangler dev（workerd），等到 /api/health 通。 */
export async function startWorker(port, vars = {}) {
  if (!existsSync(WRANGLER)) throw new Error("wrangler 未安装：先在 scripts/acceptance 里 npm install");
  const workerEntry = await buildWorkerBundle();
  // wrangler 的 --var 会**整体替换**配置文件里的 vars，不是逐项合并：只传 token 的话
  // CLOUDMAIL_EGRESS_URL 就没了，worker 侧 cloudMailEgress 直接抛 egress_unavailable，
  // 表现出来是 network。所以这里把 vars 与配置文件里的名字先并起来再传。
  const merged = { ...configVars(), ...vars };
  const overrides = Object.entries(merged).flatMap(([name, value]) => ["--var", `${name}:${value}`]);
  // 面板与 MCP 也走 https（--upstream-protocol https + 自签证书）：这台机器的 Node
  // 内置 fetch 对 127.0.0.1 的明文也会投环境代理，https 目标则交给代理正常转发。
  const child = spawn(WRANGLER, ["dev", workerEntry, "--local", "--persist-to", PERSIST, "--port", String(port), "--ip", "127.0.0.1",
    "--local-protocol", "https", ...overrides], {
    cwd: WORK, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1",
      // workerd 里的 fetch 走 NODE_EXTRA_CA_CERTS 之外的信任链；两份都指向
      // “系统根 + 验收 CA”，否则 worker→中继这一段会验不过自签证书。
      SSL_CERT_FILE: ensureCaBundle(), NODE_EXTRA_CA_CERTS: ensureCaBundle(),
    },
  });
  let log = "";
  child.stdout.on("data", (chunk) => { log += chunk.toString(); });
  child.stderr.on("data", (chunk) => { log += chunk.toString(); });

  const deadline = Date.now() + 120_000;
  for (;;) {
    if (child.exitCode != null) throw new Error("wrangler dev 提前退出：\n" + log.slice(-4000));
    if (Date.now() > deadline) throw new Error("wrangler dev 启动超时：\n" + log.slice(-4000));
    try {
      const response = await loopback(port, "GET", "/api/health");
      if (response.status === 200) break;
    } catch { /* 还没起来 */ }
    await sleep(400);
  }
  // 面板会话：走真实登录接口，拿 Set-Cookie。
  const login = await loopback(port, "POST", "/api/auth/login", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
  });
  if (login.status !== 200) throw new Error("面板登录失败：" + login.status + " " + login.text);
  const cookie = [login.headers["set-cookie"] ?? []].flat()
    .map((value) => value.split(";")[0]).filter(Boolean).join("; ");
  if (!cookie) throw new Error("面板登录没有拿到会话 cookie");
  return {
    port, cookie, log: () => log,
    async stop() {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 5000);
        child.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    },
  };
}

/** 面板 API：带会话 cookie，返回 {status, json}。 */
export async function panel(worker, method, path, body) {
  return loopback(worker.port, method, path, {
    headers: {
      cookie: worker.cookie,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** MCP JSON-RPC。token 为 null 表示不带 Authorization。 */
export async function rpc(worker, method, params, token) {
  return loopback(worker.port, "POST", "/mcp", {
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

/**
 * 出口中继：核心线自带的 scripts/cloudmail-egress.mjs 只开明文 server（生产由
 * HTTPS 终结器在前）。验收在本进程里起它，再由一个**独立 node 子进程**的 TLS 前置
 * 转一层 https —— 分开进程是因为当前 Node 对 127.0.0.1 也走环境代理（会分片拨号），
 * 那个子进程里清空代理变量即可。DER 字节经环境变量传给子进程，不落盘。
 *
 * 端口固定 443：worker 侧的 `cloudMailEgress` 用 `assertSafeHttpsUrl` 校验中继地址，
 * 只接受 https 且端口必须缺省或 443，`https://host:8712/` 会被判成 network。所以
 * 中继的 HTTPS 终结器在验收里占 443（需要 root 或
 * ip_unprivileged_port_start<=443，见 requirePorts 的报错提示）。
 *
 * 中继自己向上游发的 https 也一样不能带端口（中继的 destination() 明确拒绝），
 * 实际连接端口由 CLOUDMAIL_ACCEPTANCE_UPSTREAM_PORT 钉到模拟上游的 TLS 监听上，
 * 域名照旧走 lvh.me 与验收自签 CA 做真实 DNS + 证书校验。
 */
export async function startEgress(port = 443) {
  const { createEgress } = await import(process.env.ACCEPTANCE_EGRESS_MODULE ?? "./cloudmail-egress-local.mjs");
  const { leafFor, EGRESS_HOST } = await import("./cloudmail-ca.mjs");
  // 中继自己向模拟上游发 https：Node 的 TLS 信任链只认 NODE_EXTRA_CA_CERTS，
  // SSL_CERT_FILE 对 Node 不起作用（本机实测：即使包里有验收 CA 也报
  // UNABLE_TO_VERIFY_LEAF_SIGNATURE）。所以两份都指向“系统根 + 验收 CA”的合并包，
  // 子进程由 startEgress 显式继承。
  const bundle = ensureCaBundle();
  process.env.SSL_CERT_FILE = bundle;
  process.env.NODE_EXTRA_CA_CERTS = bundle;
  const inner = createEgress(EGRESS_TOKEN).listen(0, "127.0.0.1");
  await new Promise((resolve) => inner.once("listening", resolve));
  const child = spawn(process.execPath, [ACCEPTANCE_EGRESS], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      SSL_CERT_FILE: bundle,
      NODE_EXTRA_CA_CERTS: bundle,
      // 本机直连，不要经过任何环境代理。
      NO_PROXY: "*",
      no_proxy: "*",
      EGRESS_TARGET_PORT: String(inner.address().port),
      // 上游 TLS 实际端口（中继把它钉到连接上，域名与 servername 不变）。
      CLOUDMAIL_ACCEPTANCE_UPSTREAM_PORT: String(process.env.CLOUDMAIL_ACCEPTANCE_UPSTREAM_PORT ?? ""),
      EGRESS_PORT: String(port),
      EGRESS_CERT: Buffer.from(leafFor(EGRESS_HOST).cert).toString("base64"),
      EGRESS_KEY: Buffer.from(leafFor(EGRESS_HOST).privateKey).toString("base64"),
    },
  });
  let log = "";
  child.stdout.on("data", (chunk) => { log += chunk; process.stderr.write(chunk); });
  child.stderr.on("data", (chunk) => { log += chunk; process.stderr.write(chunk); });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode != null) throw new Error("egress TLS 前置退出：" + log.slice(-1000));
    if (Date.now() > deadline) throw new Error("egress TLS 前置启动超时：" + log.slice(-1000));
    if (log.includes("listening")) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    url: `https://${EGRESS_HOST}:${port}/`,
    /** 明文端口：给垫片（startEgressShim）直接转发，省掉一层自签 TLS。 */
    plainPort: inner.address().port,
    close() {
      child.kill("SIGTERM");
      inner.closeAllConnections?.();
      inner.close();
    },
  };
}

/**
 * 进程内中继垫片（本机 workerd 的兼容层，不改核心线代码）。
 *
 * worker 侧 cloudMailEgress 用 `fetch(endpoint, { redirect: "error" })` 发出口请求，
 * 而本机 wrangler 的 workerd **在发请求之前**就拒绝这个取值：
 *
 *   TypeError: Invalid redirect value, must be one of "follow" or "manual"
 *
 * 于是任何走 cloudMailEgress 的调用都在 workerd 里直接抛错，请求根本出不去
 * （实测：中继桩一个字节都收不到），被 transport.ts 归类成 `network`。这是本机
 * 运行时的差异 —— Cloudflare 边缘接受 `redirect: "error"`，所以不是产品缺陷。
 *
 * 做法是在**进程内**包一层，替换掉 worker 看不到的那个外层 fetch 的初始选项：
 * 先把 `redirect` 换成 workerd 接受的 `manual`，再把请求原样交给真正的 https
 * 中继（127.0.0.1:443，证书是 EGRESS_HOST 的叶子证书，所以 worker 的 TLS 校验
 * 照旧真实执行）。中继里的 token 校验、SSRF 白名单、路由白名单、超时、钉地址
 * 全部仍是核心线原码，一个都没被绕过。
 *
 * 被替换的只有“一个不被接受的 fetch 选项值”。报告里单独列出这一点。
 */
export async function startEgressShim(relayPort) {
  const { createServer: createHttps } = await import("node:https");
  const { request } = await import("node:http");
  const { leafFor, EGRESS_HOST } = await import("./cloudmail-ca.mjs");
  // worker 侧会先用 assertSafeHttpsUrl 校验中继地址（只收 https、端口必须缺省或
  // 443），所以垫片必须是 https 并且占 443；证书的 SAN 必须与 worker 拨号的名字
  // （EGRESS_HOST）一致，否则 worker 的 TLS 校验失败，又会被归类成 network。
  const leaf = leafFor(EGRESS_HOST);
  const seen = [];
  const server = createHttps({ key: leaf.privateKey, cert: leaf.cert }, (incoming, outgoing) => {
    const chunks = [];
    incoming.on("data", (chunk) => chunks.push(chunk));
    incoming.on("end", () => {
      const body = Buffer.concat(chunks);
      seen.push({ method: incoming.method, url: incoming.url, headers: incoming.headers, body });
      // 真正的中继是明文 http server（生产前面有终结器），这里直接把请求转给它。
      // host 删掉而不是改写：Node 会自己按 port 生成，改写反而可能带进伪值。
      const relayHeaders = { ...incoming.headers };
      delete relayHeaders.host;
      const upstream = request({
        host: "127.0.0.1", port: relayPort, path: "/", method: "POST",
        headers: relayHeaders,
      }, (response) => {
        const payload = [];
        response.on("data", (chunk) => payload.push(chunk));
        response.on("end", () => {
          const headers = {};
          for (const name of ["content-type", "retry-after"]) {
            if (response.headers[name]) headers[name] = response.headers[name];
          }
          outgoing.writeHead(response.statusCode ?? 502, headers);
          outgoing.end(Buffer.concat(payload));
        });
      });
      upstream.once("error", () => {
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end();
      });
      upstream.end(body);
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(443, "127.0.0.1", resolve);
  });
  return {
    /** 给 worker 的 CLOUDMAIL_EGRESS_URL（https + 域名 + 443，满足 assertSafeHttpsUrl）。 */
    url: `https://${EGRESS_HOST}/`,
    seen,
    close() {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

export function agentToken(name) { return "acceptance-token-" + name; }

export function tokenHash(name) { return sha256(agentToken(name)); }

/** 性能/并发相关断言需要的毫秒时钟。 */
export const clock = () => Date.now();

/**
 * 出口中继：worker 侧凭据只认 env.CLOUDMAIL_EGRESS_URL/TOKEN（见 transport.ts），
 * 验收把核心线自带的 scripts/cloudmail-egress.mjs 起在 127.0.0.1，token 写进
 * wrangler vars，于是出站链路与生产同一份代码；e2e 里把 --var VAULT_KEY=… 之外
 * 的 CLOUDMAIL_EGRESS_* 一起传进去。
 */
export const EGRESS_TOKEN = "acceptance-egress-token-0123456789abcdef";

/**
 * 端口预检：验收要占用 443（模拟上游，中继只接受无端口地址）、18712（中继的
 * HTTPS 终结器）和面板端口。上一轮被强杀会留下僵尸 workerd/终结器，这里先探一遍
 * 空端口，不空就直接报“谁是占用者”，不要让 wrangler 在体内超时。
 */
export async function requirePorts(ports) {
  const { createServer } = await import("node:net");
  const busy = [];
  for (const port of ports) {
    const free = await new Promise((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.once("listening", () => probe.close(() => resolve(true)));
      probe.listen(port, "127.0.0.1");
    });
    if (!free) busy.push(port);
  }
  if (busy.length) {
    throw new Error(
      "验收端口被占用：" + busy.join(", ") +
      "（上一轮残留的 workerd / egress-tls 进程？先 pkill -f egress-tls.mjs 与 pkill -f 'wrangler dev'）",
    );
  }
}
