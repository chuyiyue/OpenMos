// 适配器契约（方案 §5）。所有数据源共用同步生命周期、错误分类、重试与
// 日志机制；适配器只负责"怎么跟这一个服务说话"。

import type { ConnectionResult, ProviderContext, RemoteCollection, SyncInput, SyncPage } from "../types";

export interface ProviderCapabilities {
  calendar: boolean;
  todos: boolean;
  // 是否支持服务商标增量（syncToken / delta / ctag）。
  incremental: boolean;
  webhook: boolean;
}

export interface ProviderConfigField {
  key: string;
  label: string;
  type: "text" | "url" | "password" | "select";
  // secret 字段只写不读：接口永不回显。
  secret: boolean;
  required: boolean;
  options?: string[];
  help?: string;
}

export interface AgendaProvider {
  id: string;
  label: string;
  // 授权方式：ics_url = 订阅地址即凭据；oauth = 公共授权模块；
  // credentials = 应用密码 / API token。
  auth: { method: "ics_url" | "oauth" | "credentials"; note?: string };
  capabilities: ProviderCapabilities;
  configFields: ProviderConfigField[];
  // 发现账户下可同步的日历/清单。
  discover(ctx: ProviderContext): Promise<RemoteCollection[]>;
  // 拉取一个集合的一页数据。分页用 nextPageToken 续，本快照收尾时
  // snapshotComplete 必须为 true；未变更（304）时 unchanged 为 true。
  sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage>;
  checkConnection(ctx: ProviderContext): Promise<ConnectionResult>;
}

// 面板与接口可见的声明信息。
export interface ProviderDescriptor {
  id: string;
  label: string;
  auth: AgendaProvider["auth"];
  capabilities: ProviderCapabilities;
  configFields: ProviderConfigField[];
}
