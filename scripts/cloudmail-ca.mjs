// 验收专用自签 CA：给 mock-cloudmail.lvh.me 与 egress-mock-cloudmail.lvh.me
// 现签叶子证书，让“worker → 出口中继 → 模拟上游”这条 https 链路端到端可信。
// CA 的 cert/key 由 scripts/acceptance/ensure-ca.sh 生成，不进仓库。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CA_DIR = join(dirname(fileURLToPath(import.meta.url)), "acceptance");

/** 模拟上游的域名（公共 DNS 解析到 127.0.0.1）与出口中继的域名。 */
// 模拟上游与出口中继都用 lvh.me 的子域：lvh.me 是公共 DNS 上的通配域，永远解析到
// 127.0.0.1，所以整条出站链路（worker → 中继 → 上游）仍是真实的 DNS + TLS，只是
// 端点落在本机，不需要改 hosts、也不碰任何真实 CloudMail 实例。
export const MOCK_HOST = "cloudmail-acceptance.lvh.me";
export const EGRESS_HOST = "cloudmail-egress-acceptance.lvh.me";
const cache = new Map();

/** 给 hostname 签一张叶子证书，返回 {privateKey, cert}（缓存到进程结束）。 */
export function leafFor(hostname) {
  if (cache.has(hostname)) return cache.get(hostname);
  const work = mkdtempSync(join(tmpdir(), "cloudmail-leaf-"));
  const key = join(work, "leaf.key");
  const csr = join(work, "leaf.csr");
  const ext = join(work, "leaf.ext");
  const cert = join(work, "leaf.pem");
  writeFileSync(ext, [
    `subjectAltName=DNS:${hostname}`,
    "basicConstraints=CA:FALSE",
    "keyUsage=digitalSignature,keyEncipherment",
    "extendedKeyUsage=serverAuth",
    "",
  ].join("\n"));
  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", csr, "-subj", `/CN=${hostname}`], { stdio: "ignore" });
  // 叶子私钥走独立临时文件：openssl 的 -keyout 缺省会追加写，同一路径会攒出两把
  // 密钥，签出的证书便和第一把对不上（ERR_OSSL_X509_KEY_VALUES_MISMATCH）。
  execFileSync("openssl", ["x509", "-req", "-in", csr, "-CA", join(CA_DIR, "acceptance-ca.pem"), "-CAkey", join(CA_DIR, "acceptance-ca.key"),
    "-CAcreateserial", "-out", cert, "-days", "30", "-sha256", "-extfile", ext], { stdio: "ignore" });
  const value = { privateKey: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  cache.set(hostname, value);
  // 临时目录在 /tmp（tmpfs，2G）：一次验收会签好几张叶子证书，不及时删很快把盘写满
  // （本机实测过一次 ENOSPC，六十多个 leaf 目录）。
  rmSync(work, { recursive: true, force: true });
  return value;
}

export const CA_PATH = join(CA_DIR, "acceptance-ca.pem");
