// 验收用出口中继：核心线的 scripts/cloudmail-egress.mjs 按设计只放行公网地址，
// 而本机模拟上游必须落 127.0.0.1。这里把核心线源码当数据加载一份，只改“依赖从哪
// 来”（node:* 的内置模块改从 globalThis 取，相对导入改绝对值），再注入一个只对
// 验收自己两个域名返回环回的 lookup 和一个“本机也算公网”的判定 —— 后者只作用于
// 127.0.0.1，其它地址照旧走核心线的完整黑名单。路由白名单、token 校验、超时、
// TLS 校验、钉地址全部仍是核心线原码。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as nodeCrypto from "node:crypto";
import * as nodeDns from "node:dns/promises";
import * as nodeHttp from "node:http";
import * as nodeHttps from "node:https";
import * as nodeNet from "node:net";
import * as nodeUrl from "node:url";

import { MOCK_HOST, EGRESS_HOST } from "./cloudmail-ca.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const locals = new Map([[MOCK_HOST, "127.0.0.1"], [EGRESS_HOST, "127.0.0.1"]]);
const LOOPBACK_ONLY = "127.0.0.1";

const lookup = async (hostname, options = {}) => {
  const address = locals.get(hostname);
  if (!address) return nodeDns.lookup(hostname, options);
  return options?.all ? [{ address, family: 4 }] : { address, family: 4 };
};

const source = readFileSync(join(HERE, "cloudmail-egress.mjs"), "utf8");
const imports = {
  "node:crypto": "timingSafeEqual",
  "node:dns/promises": "lookup",
  "node:http": "createServer",
  "node:https": "request as httpsRequest",
  "node:net": "BlockList, isIPv4",
  "node:url": "pathToFileURL",
};
/**
 * 出口 TLS 的“钉端口”包装。
 *
 * 中继的 destination() 按契约拒绝带端口的地址，所以它只能向上游发
 * `https://<host>/…`，也就是 443。本机跑验收时 443 不是随便能用的，也常常被别的
 * 进程占着；更稳的做法是把“连到哪”与“验哪个名字”分开：域名照旧是
 * `cloudmail-acceptance.lvh.me`（决定 SNI 与证书校验），连接端口换成
 * CLOUDMAIL_ACCEPTANCE_UPSTREAM_PORT 指定的那个。servername 一定显式保留，否则
 * Node 会用 `host` 选项（127.0.0.1）去验证书。没设该变量时原样透传，等于生产行为。
 */
const UPSTREAM_PORT = Number(process.env.CLOUDMAIL_ACCEPTANCE_UPSTREAM_PORT || 0);
function pinnedHttpsRequest(target, options, callback) {
  if (!UPSTREAM_PORT) return nodeHttps.request(target, options, callback);
  const url = target instanceof URL ? target : new URL(String(target));
  const patched = { ...options, port: UPSTREAM_PORT, servername: options.servername ?? url.hostname };
  // 本机模拟上游的证书是验收自签 CA 现签的；信任链用 `ca` 显式给，不依赖环境变量
  // （Node 只认 NODE_EXTRA_CA_CERTS，且 SSL_CERT_FILE 在这台机器上已被沙箱代理占用）。
  const ca = readFileSync(join(HERE, "acceptance", "ssl-cert-file.pem"));
  return nodeHttps.request(url, { ...patched, ca }, callback);
}

let patched = source.replace(/^#!.*\n/, "");
for (const [module, names] of Object.entries(imports)) {
  const line = `import { ${names} } from "${module}";`;
  if (!patched.includes(line)) throw new Error("cloudmail-egress-local: 核心线中继的导入行变了，验收注入点需要同步：" + line);
  // `request as httpsRequest` 这种别名要按**本地名**取绑定（验收注入的是
  // httpsRequest，不是 request），否则 patched 源码拿到 undefined。
  const locals2 = names.split(",").map((part) => part.trim()).map((part) => part.includes(" as ")
    ? `const ${part.split(" as ")[1].trim()} = globalThis.__acceptance["${part.split(" as ")[1].trim()}"];`
    : `const ${part} = globalThis.__acceptance["${part}"];`).join(" ");
  patched = patched.replace(line, locals2);
}
// 本机环回在验收里就是“模拟上游”，只放开这一个地址。
patched = patched.replace(
  "  return isIPv4(address) && !nonPublic.check(address, \"ipv4\");",
  `  return address === "${LOOPBACK_ONLY}" || (isIPv4(address) && !nonPublic.check(address, "ipv4"));`,
);
if (!patched.includes(LOOPBACK_ONLY)) throw new Error("cloudmail-egress-local: 核心线中继的公网判定行变了，验收注入点需要同步");
// 注入给核心线源码的绑定表（核心线的 `import {…} from "node:…"` 会被换成读这里）。
// 放在这里而不是前面：pinnedHttpsRequest 是函数声明，提前引用只会在装配对象时
// 拿到 undefined。
const bindings = { timingSafeEqual: nodeCrypto.timingSafeEqual, lookup, createServer: nodeHttp.createServer,
  httpsRequest: pinnedHttpsRequest, BlockList: nodeNet.BlockList, isIPv4: nodeNet.isIPv4, pathToFileURL: nodeUrl.pathToFileURL };
// 调试钩子：ACCEPTANCE_TRACE=1 时把中继内部的拒绝原因打到 stderr（只在验收本机用）。
if (process.env.ACCEPTANCE_TRACE === "1") {
  patched = patched.replace("    } catch {\n      status(outgoing, 400);",
    "    } catch (error) {\n      console.error('RELAY REJECT', error && error.message);\n      status(outgoing, 400);");
  patched = patched.replace('return status(outgoing, 403);\n    const controller',
    'return (console.error("RELAY 403 auth", incoming.method, incoming.url), status(outgoing, 403));\n    const controller');
}
patched = patched.replace(/from "\.\/([^"]+)"/g, (_match, file) => `from "${new URL(file, import.meta.url).href}"`);

globalThis.__acceptance = bindings;
const egress = await import("data:text/javascript;base64," + Buffer.from(patched).toString("base64"));

export const { createEgress, destination, publicIPv4 } = egress;
