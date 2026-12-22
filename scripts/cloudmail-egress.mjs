#!/usr/bin/env node
// Run behind an HTTPS terminator. Requests and bodies must be excluded from its logs.
import { timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { pathToFileURL } from "node:url";

const routes = new Map([
  ["login", "POST"], ["my/loginUserInfo", "GET"],
  ["email/list", "GET"], ["email/send", "POST"], ["email/delete", "DELETE"],
  ["account/list", "GET"], ["account/add", "POST"], ["account/delete", "DELETE"],
  ["user/list", "GET"], ["user/add", "POST"], ["user/setStatus", "PUT"], ["user/delete", "DELETE"],
  ["allEmail/list", "GET"], ["allEmail/delete", "DELETE"],
  ["regKey/list", "GET"], ["regKey/add", "POST"], ["regKey/history", "GET"], ["regKey/delete", "DELETE"],
]);

const nonPublic = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 3],
]) nonPublic.addSubnet(address, bits);

export function publicIPv4(address) {
  return isIPv4(address) && !nonPublic.check(address, "ipv4");
}

export function destination(raw, method) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
      !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(url.hostname) ||
      /\.(?:localhost|local|internal|home|lan|test|invalid)$/.test(url.hostname) ||
      url.hostname === "metadata.goog" || url.href.length > 8000) throw new Error("invalid_destination");
  const parts = url.pathname.match(/^\/(?:[A-Za-z0-9_-]+\/)*api\/(.+)$/);
  if (!parts || routes.get(parts[1]) !== method) throw new Error("invalid_route");
  return url;
}

function status(response, code) {
  if (!response.headersSent) response.writeHead(code);
  response.end();
}

export function createEgress(secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Missing egress secret");
  const expected = Buffer.from("Bearer " + secret);
  return createServer({ headersTimeout: 5000, requestTimeout: 6000 }, async (incoming, outgoing) => {
    const supplied = Buffer.from(incoming.headers.authorization ?? "");
    if (incoming.method !== "POST" || incoming.url !== "/" ||
      supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return status(outgoing, 403);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5800);
    outgoing.once("close", () => { clearTimeout(timer); controller.abort(); });
    try {
      const method = incoming.headers["x-cloudmail-method"];
      const target = destination(incoming.headers["x-cloudmail-destination"], method);
      const token = incoming.headers["x-cloudmail-token"];
      if (token && !/^[A-Za-z0-9_.-]{1,8192}$/.test(token)) return status(outgoing, 400);
      const chunks = [];
      let size = 0;
      for await (const chunk of incoming) {
        size += chunk.length;
        if (size > 512 * 1024) return status(outgoing, 413);
        chunks.push(chunk);
      }
      const addresses = await lookup(target.hostname, { family: 4, all: true });
      if (!addresses.length || addresses.some(({ address }) => !publicIPv4(address))) return status(outgoing, 403);
      const pinned = addresses[0];
      const headers = { accept: "application/json", "accept-encoding": "identity" };
      if (token) headers.authorization = token;
      if (method === "POST" || method === "PUT") {
        headers["content-type"] = "application/json";
        headers["content-length"] = size;
      } else if (size) return status(outgoing, 400);
      const remote = httpsRequest(target, {
        method, headers, signal: controller.signal, family: 4, agent: false, rejectUnauthorized: true,
        lookup: (_host, options, done) => options.all ? done(null, [pinned]) : done(null, pinned.address, 4),
      });
      remote.once("error", () => {
        if (outgoing.headersSent) outgoing.destroy();
        else status(outgoing, 502);
      });
      remote.once("response", async (response) => {
        const code = response.statusCode ?? 502;
        if (code >= 300 && code < 400) {
          response.destroy();
          return status(outgoing, 400);
        }
        try {
          const payload = [];
          let bytes = 0;
          for await (const chunk of response) {
            bytes += chunk.length;
            if (bytes > 1024 * 1024) {
              response.destroy();
              return status(outgoing, 413);
            }
            payload.push(chunk);
          }
          const headers = { "content-type": "application/json" };
          if (response.headers["retry-after"]) headers["retry-after"] = response.headers["retry-after"];
          outgoing.writeHead(code, headers);
          outgoing.end(Buffer.concat(payload, bytes));
        } catch {
          status(outgoing, 502);
        }
      });
      remote.end(Buffer.concat(chunks, size));
    } catch {
      status(outgoing, 400);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createEgress(process.env.CLOUDMAIL_EGRESS_TOKEN).listen(Number(process.env.CLOUDMAIL_EGRESS_PORT ?? 8704), "127.0.0.1");
}
