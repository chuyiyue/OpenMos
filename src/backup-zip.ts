// 纯 store（不压缩）的 zip 写入器，给 WebDAV 目标把整棵目录树打成一个包。
//
// 为什么不用第三方库：Workers 里能用的压缩只有 CompressionStream 的 gzip /
// deflate，没有 zip 容器；引一个 npm 包（fflate 等）会新增构建依赖，而 v1
// 只需要一个能 PUT 上云的包。store 模式零依赖、字节可预期，代价是体积约等于
// 原文件之和（配置包是纯文本，量级在几十 KB 到几 MB）。这是有意取舍，报告
// 里已注明。
//
// 结构与常见 zip 一致：每个文件一条 local file header + 数据，末尾 central
// directory + EOCD，文件名按 UTF-8 写（general purpose bit 11）。

import { BackupError } from "./backup-net";

export interface ZipInput {
  path: string;
  text: string;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosStamp(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const time =
    (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  return { time: time & 0xffff, date: day & 0xffff };
}

function u16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value & 0xffff, true);
}

function u32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

export function zipStore(files: ZipInput[], at: Date): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const stamp = dosStamp(at);
  const entries = files.map((file) => {
    const name = encoder.encode(file.path.replace(/\\/g, "/"));
    const data = encoder.encode(file.text);
    return { name, data, crc: crc32(data) };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const entry of entries) {
    localSize += 30 + entry.name.length + entry.data.length;
    centralSize += 46 + entry.name.length;
  }
  const total = localSize + centralSize + 22;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;

  for (const entry of entries) {
    u32(view, offset, 0x04034b50);
    u16(view, offset + 4, 20); // version needed
    u16(view, offset + 6, 0x0800); // UTF-8 file name
    u16(view, offset + 8, 0); // store
    u16(view, offset + 10, stamp.time);
    u16(view, offset + 12, stamp.date);
    u32(view, offset + 14, entry.crc);
    u32(view, offset + 18, entry.data.length);
    u32(view, offset + 22, entry.data.length);
    u16(view, offset + 26, entry.name.length);
    u16(view, offset + 28, 0);
    out.set(entry.name, offset + 30);
    out.set(entry.data, offset + 30 + entry.name.length);
    offset += 30 + entry.name.length + entry.data.length;
  }

  const centralOffset = offset;
  for (const entry of entries) {
    u32(view, offset, 0x02014b50);
    u16(view, offset + 4, 20); // version made by
    u16(view, offset + 6, 20); // version needed
    u16(view, offset + 8, 0x0800);
    u16(view, offset + 10, 0);
    u16(view, offset + 12, stamp.time);
    u16(view, offset + 14, stamp.date);
    u32(view, offset + 16, entry.crc);
    u32(view, offset + 20, entry.data.length);
    u32(view, offset + 24, entry.data.length);
    u16(view, offset + 28, entry.name.length);
    u16(view, offset + 30, 0); // extra
    u16(view, offset + 32, 0); // comment
    u16(view, offset + 34, 0); // disk
    u16(view, offset + 36, 0); // internal attrs
    u32(view, offset + 38, 0); // external attrs
    u32(view, offset + 42, 0); // local header offset, filled in below
    offset += 46 + entry.name.length;
  }

  // Central directory local-header offsets, filled in a second pass so the
  // loop above stays readable.
  let dataOffset = 0;
  let centralCursor = centralOffset;
  for (const entry of entries) {
    u32(view, centralCursor + 42, dataOffset);
    out.set(entry.name, centralCursor + 46);
    dataOffset += 30 + entry.name.length + entry.data.length;
    centralCursor += 46 + entry.name.length;
  }

  offset = centralCursor;
  u32(view, offset, 0x06054b50);
  u16(view, offset + 4, 0);
  u16(view, offset + 6, 0);
  u16(view, offset + 8, entries.length);
  u16(view, offset + 10, entries.length);
  u32(view, offset + 12, centralSize);
  u32(view, offset + 16, centralOffset);
  u16(view, offset + 20, 0);
  return out;
}

export const MAX_BACKUP_BYTES = 8 * 1024 * 1024;
export const MAX_BACKUP_FILES = 4000;

export function storedZipSize(files: ZipInput[]): number {
  const encoder = new TextEncoder();
  return files.reduce((size, file) => size + 76 + 2 * encoder.encode(file.path).length + encoder.encode(file.text).length, 22);
}

export function validateBackupPath(path: string): void {
  if (!/^[A-Za-z0-9_./~+-]{1,512}$/.test(path) ||
      path.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new BackupError("备份含不安全的文件路径");
  }
}

// Read the store-only layout written above and cross-check both directories.
export function readStoredZip(bytes: Uint8Array): Map<string, string> {
  if (bytes.length > MAX_BACKUP_BYTES) throw new BackupError("备份大小超限", 413);
  const broken = () => new BackupError("ZIP 文件损坏或格式不受支持");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const short = (offset: number) => view.getUint16(offset, true);
  const long = (offset: number) => view.getUint32(offset, true);
  const end = bytes.length - 22;
  if (end < 0 || long(end) !== 0x06054b50 || long(end + 4) !== 0 || short(end + 20) !== 0) throw broken();
  const count = short(end + 10);
  if (count > MAX_BACKUP_FILES) throw new BackupError("备份文件数量超限", 413);
  const directory = long(end + 16);
  if (short(end + 8) !== count || directory + long(end + 12) !== end) throw broken();

  const files = new Map<string, string>();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const decode = (start: number, stop: number): string => {
    try { return decoder.decode(bytes.subarray(start, stop)); } catch { throw broken(); }
  };
  let central = directory;
  let local = 0;
  for (let i = 0; i < count; i++) {
    if (central + 46 > end || local + 30 > directory ||
        long(central) !== 0x02014b50 || long(local) !== 0x04034b50 || long(central + 42) !== local) throw broken();
    const flags = short(central + 8);
    if ((flags & ~0x0800) !== 0 || short(local + 6) !== flags || short(central + 34) !== 0) throw broken();
    if (short(central + 10) !== 0 || short(local + 8) !== 0) throw new BackupError("请上传未压缩的 OpenMos ZIP 备份");
    const length = long(central + 24);
    const nameLength = short(central + 28);
    const checksum = long(central + 16);
    const start = local + 30 + nameLength + short(local + 28);
    const stop = start + length;
    const next = central + 46 + nameLength + short(central + 30) + short(central + 32);
    if (next > end || stop > directory || long(central + 20) !== length ||
        long(local + 18) !== length || long(local + 22) !== length ||
        long(local + 14) !== checksum || short(local + 26) !== nameLength) throw broken();
    const path = decode(central + 46, central + 46 + nameLength);
    validateBackupPath(path);
    if (path !== decode(local + 30, local + 30 + nameLength) ||
        crc32(bytes.subarray(start, stop)) !== checksum || files.has(path)) throw broken();
    files.set(path, decode(start, stop));
    local = stop;
    central = next;
  }
  if (local !== directory || central !== end) throw broken();
  return files;
}
