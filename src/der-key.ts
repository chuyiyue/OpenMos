// Shared DER helpers for private-key files.
//
// Two features read private keys: the SSH probe (src/ssh-probe.ts) and the
// GitHub App key used by repository storage (src/repo-storage.ts). Workers
// WebCrypto importKey only accepts PKCS#8, while GitHub hands out PKCS#1
// ("BEGIN RSA PRIVATE KEY"); the helpers here wrap PKCS#1 into a PKCS#8 DER
// envelope so both features accept the key GitHub actually generates.

// A plain Error, not the SSH probe's typed error: callers here only need the
// message, and `instanceof` survives the downlevelling through the prototype.
export class DerKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DerKeyError";
  }
}

class DerReader {
  private off = 0;
  private buf: Uint8Array;
  constructor(buf: Uint8Array) { this.buf = buf; }
  private readLen(): number {
    let len = this.buf[this.off++];
    if (len & 0x80) {
      const n = len & 0x7f;
      len = 0;
      for (let i = 0; i < n; i++) len = (len << 8) | this.buf[this.off++];
    }
    return len;
  }
  readTlv(tag: number): Uint8Array {
    if (this.buf[this.off++] !== tag) throw new DerKeyError("私钥格式无法识别");
    const len = this.readLen();
    const out = this.buf.slice(this.off, this.off + len);
    this.off += len;
    return out;
  }
  seq(): DerReader {
    return new DerReader(this.readTlv(0x30));
  }
  int(): Uint8Array {
    return this.readTlv(0x02);
  }
  octetString(): Uint8Array {
    return this.readTlv(0x04);
  }
  oid(): string {
    const bytes = this.readTlv(0x06);
    const parts: number[] = [Math.floor(bytes[0] / 40), bytes[0] % 40];
    let value = 0;
    for (let i = 1; i < bytes.length; i++) {
      value = (value << 7) | (bytes[i] & 0x7f);
      if (!(bytes[i] & 0x80)) {
        parts.push(value);
        value = 0;
      }
    }
    return parts.join(".");
  }
  skipAny(): void {
    const tag = this.buf[this.off++];
    void tag;
    const len = this.readLen();
    this.off += len;
  }
  rest(): Uint8Array {
    return this.buf.slice(this.off);
  }
  done(): boolean {
    return this.off >= this.buf.length;
  }
}

export function derReader(buf: Uint8Array): DerReader {
  return new DerReader(buf);
}

// rsaEncryption, id-ecPublicKey, Ed25519 — the AlgorithmIdentifier OIDs that
// appear in a PKCS#8 PrivateKeyInfo.
export const OID_RSA = "1.2.840.113549.1.1.1";
export const OID_EC = "1.2.840.10045.2.1";
export const OID_ED25519 = "1.3.101.112";

function derLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  const bytes: number[] = [];
  for (let n = len; n > 0; n >>= 8) bytes.unshift(n & 0xff);
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag: number, body: Uint8Array): Uint8Array {
  const head = new Uint8Array([tag]);
  return concatBytes(head, derLength(body.length), body);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function pemToDer(pem: string): { label: string; der: Uint8Array } {
  const begin = /-----BEGIN ([A-Z ]+)-----/.exec(pem);
  if (!begin) throw new DerKeyError("私钥格式无法识别");
  const body = pem.replace(/-----BEGIN [A-Z ]+-----/, "").replace(/-----END [A-Z ]+-----/, "");
  const clean = body.replace(/[^A-Za-z0-9+/=]/g, "");
  if (!clean) throw new DerKeyError("私钥内容为空");
  let raw: string;
  try {
    raw = atob(clean);
  } catch {
    throw new DerKeyError("私钥内容不是有效的 PEM");
  }
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return { label: begin[1], der };
}

// Encodes a dotted OID ("1.2.840.113549.1.1.1") as DER content bytes: the
// first two arcs pack into one byte, the rest are base-128 with the high bit
// set on every byte but the last.
function derOid(dotted: string): Uint8Array {
  const arcs = dotted.split(".").map(Number);
  const out = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const chunk: number[] = [arc & 0x7f];
    for (let n = Math.floor(arc / 128); n > 0; n = Math.floor(n / 128)) chunk.unshift((n & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return Uint8Array.from(out);
}

// Wraps a PKCS#1 RSAPrivateKey into PKCS#8 PrivateKeyInfo:
//   SEQ { int 0, SEQ { OID rsaEncryption, NULL }, octetstring pkcs1 }
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  // Validate the shape before wrapping so a truncated key fails here rather
  // than inside importKey.
  const seq = new DerReader(pkcs1).seq();
  const ints: Uint8Array[] = [];
  while (!seq.done()) ints.push(seq.int());
  if (ints.length < 9) throw new DerKeyError("RSA 私钥不完整");
  const oid = derOid(OID_RSA);
  const algorithm = derWrap(0x30, concatBytes(derWrap(0x06, oid), Uint8Array.from([0x05, 0x00])));
  return derWrap(0x30, concatBytes(Uint8Array.from([0x02, 0x01, 0x00]), algorithm, derWrap(0x04, pkcs1)));
}

// Both PEM envelopes GitHub App keys come in, resolved to PKCS#8 DER either way:
// "BEGIN PRIVATE KEY" is already PKCS#8 and passes through, "BEGIN RSA PRIVATE
// KEY" is PKCS#1 and gets wrapped. Anything else is rejected with a message the
// panel can show to an operator.
export function rsaKeyPkcs8(pem: string): { pkcs8: Uint8Array; label: string; converted: boolean } {
  const { label, der } = pemToDer(pem);
  if (label === "PRIVATE KEY") {
    try {
      const seq = new DerReader(der).seq();
      seq.int();
      seq.seq().oid();
    } catch {
      throw new DerKeyError("私钥结构无法识别，请重新下载 GitHub App 私钥");
    }
    return { pkcs8: der, label, converted: false };
  }
  if (label === "RSA PRIVATE KEY") return { pkcs8: pkcs1ToPkcs8(der), label, converted: true };
  if (label === "ENCRYPTED PRIVATE KEY") throw new DerKeyError("私钥设置了口令，暂不支持");
  if (label === "OPENSSH PRIVATE KEY") throw new DerKeyError("请填写 GitHub App 生成的 PEM 私钥，不要用 OpenSSH 私钥");
  throw new DerKeyError("私钥格式无法识别，请用 GitHub App 生成的 PEM 私钥");
}
