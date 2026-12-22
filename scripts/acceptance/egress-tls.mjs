// 验收用“HTTPS 终结器”替身。
//
// 核心线的 scripts/cloudmail-egress.mjs 按生产形态只开明文 server，前面有一台
// HTTPS 终结器。验收要在本机把这条链路跑成真 https，所以这里起一个 https
// server：收到请求后用 node:http 重新发一遍给明文中继（而不是手工拼字节转发），
// 请求行/头/分块与 body 全交给 Node 的 HTTP 客户端，中继才读得到
// x-cloudmail-destination / x-cloudmail-token 这些自定义头。
//
// 证书由验收自签 CA 现签，PEM 经环境变量传进来，不落盘。
import { createServer as createHttp, request as httpRequest } from "node:http";
import { createServer as createHttps } from "node:https";

const cert = Buffer.from(process.env.EGRESS_CERT, "base64").toString();
const key = Buffer.from(process.env.EGRESS_KEY, "base64").toString();
const target = { host: "127.0.0.1", port: Number(process.env.EGRESS_TARGET_PORT) };

const server = createHttps({ cert, key }, (incoming, outgoing) => {
  if (process.env.EGRESS_TRACE === "1") console.error("TERMINATOR", incoming.method, incoming.url);
  const headers = { ...incoming.headers };
  delete headers.host;
  delete headers.connection;
  delete headers["transfer-encoding"];
  const relayed = httpRequest({ ...target, method: incoming.method, path: incoming.url, headers }, (response) => {
    const reply = {};
    if (response.headers["content-type"]) reply["content-type"] = response.headers["content-type"];
    if (response.headers["retry-after"]) reply["retry-after"] = response.headers["retry-after"];
    outgoing.writeHead(response.statusCode ?? 502, reply);
    response.pipe(outgoing);
  });
  relayed.once("error", () => {
    if (!outgoing.headersSent) outgoing.writeHead(502);
    outgoing.end();
  });
  incoming.pipe(relayed);
});

server.listen(Number(process.env.EGRESS_PORT), "127.0.0.1", () => console.log("listening"));
