// Bindings the Worker reads. Kept local so the source type-checks without a
// generated worker-configuration.d.ts or an npm types package.

export interface D1PreparedStatement {
  bind(...values: Array<string | number | Uint8Array | null>): D1PreparedStatement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results?: T[] } | T[]>;
  run(): Promise<{ success: boolean; meta: { changes: number } }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown>;
}

export interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

// R2 存储桶的最小接口（存储空间：备份包/产物/附件/分享）。本地 dev
// 未绑定时缺省，存储接口直接回 503，不影响其他板块。
export interface R2ObjectBody {
  body: ReadableStream;
  size: number;
}
export interface R2Bucket {
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
}

export interface Env {
  ASSETS: {
    fetch(input: Request | string): Promise<Response>;
  };
  DB: D1Database;
  AI?: AiBinding;
  STORAGE?: R2Bucket;
  ADMIN_USERNAME?: string;
  BUILD_ID?: string;
  // Date release YY.MM.DD.x. scripts/deploy.sh injects it. Blank locally.
  APP_VERSION?: string;
  // Singapore-time ISO timestamp of the production deploy. Blank locally.
  DEPLOYED_AT?: string;
  ADMIN_PASSWORD?: string;
  // Optional Worker var/secret. Blank falls back to the built-in model.
  AI_MODEL?: string;
  // Optional. Seals TOTP secrets. Blank stores them with a plain: prefix.
  CONTENT_KEY?: string;
}

export interface WaitCtx {
  waitUntil(promise: Promise<unknown>): void;
}

export interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}
