// Small shared helpers that used to be redefined per module.

export function rowsOf<T>(value: { results?: T[] } | T[] | null | undefined): T[] {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.results)) return value.results;
  return [];
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

// 16 random bytes as 32 hex chars. ID formats are persisted in D1, so callers
// that historically used crypto.randomUUID() keep their own format.
export function newIdHex(prefix: string): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return prefix + bytesToHex(bytes);
}

export function isMissingSchemaMeta(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no such table:?\s*schema_meta/i.test(message);
}

// Base for the per-module *Error classes: they only add a name, the payload is
// always an HTTP status plus a user-facing message.
export class StatusError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function diffTitle(diffJson: string | null): string | null {
  if (!diffJson) return null;
  try {
    const parsed = JSON.parse(diffJson) as { title?: unknown };
    return typeof parsed.title === "string" && parsed.title ? parsed.title : null;
  } catch {
    return null;
  }
}

export function quoted(title: string | null): string {
  return title ? `「${title}」` : "";
}
