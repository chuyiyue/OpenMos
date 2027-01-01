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

// Vectorize 绑定的最小接口。本地 dev 没有索引时绑定缺省，所有调用方都必须
// 在缺失时直接降级为纯词法检索。
export interface VectorizeMatch {
  id: string;
  score: number;
  metadata?: Record<string, unknown>;
}

export interface VectorizeIndex {
  query(
    vector: number[],
    options?: { topK?: number; returnMetadata?: "none" | "indexed" | "all" },
  ): Promise<{ matches?: VectorizeMatch[] }>;
  upsert(
    vectors: Array<{ id: string; values: number[]; metadata?: Record<string, unknown> }>,
  ): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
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
  // 记忆向量索引（hivemos-memories）。本地 dev 不绑定，搜索与回填自动降级。
  MEMORY_VECTORS?: VectorizeIndex;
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
