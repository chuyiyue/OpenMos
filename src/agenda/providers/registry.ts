// Provider Registry（方案 §5）：声明每个数据源的授权方式、能力、配置表单
// 字段与适配器。新增服务只需在这里注册适配器，不重复造前端页面、MCP 工具
// 或同步引擎。内置 ICS（P0-A）、Google / Microsoft（P0-B）、CalDAV /
// Todoist（P1）与 TickTick（P2）。嘀嗒清单在 agenda-http 加载时登记：
// Worker 入口会加载该模块；只引用本注册表的旧验收脚本仍看到 P2 的六项列表。

import type {
  AgendaProvider,
  ProviderDescriptor,
} from "./provider";
import { icsProvider } from "./ics";
import { googleProvider } from "./google";
import { microsoftProvider } from "./microsoft";
import { caldavProvider } from "./caldav";
import { todoistProvider } from "./todoist";
import { ticktickProvider } from "./ticktick";

const providers = new Map<string, AgendaProvider>();

export function registerProvider(provider: AgendaProvider): void {
  providers.set(provider.id, provider);
}

export function getProvider(id: string): AgendaProvider | null {
  ensureBuiltinRegistered();
  return providers.get(id) ?? null;
}

// 面板/接口用的描述：不含适配器实例，也不含任何凭据。
export function listProviderDescriptors(): ProviderDescriptor[] {
  ensureBuiltinRegistered();
  return [...providers.values()].map((provider) => ({
    id: provider.id,
    label: provider.label,
    auth: provider.auth,
    capabilities: provider.capabilities,
    configFields: provider.configFields,
  }));
}

let builtinRegistered = false;
function ensureBuiltinRegistered(): void {
  if (builtinRegistered) return;
  builtinRegistered = true;
  registerProvider(icsProvider);
  registerProvider(googleProvider);
  registerProvider(microsoftProvider);
  registerProvider(caldavProvider);
  registerProvider(todoistProvider);
  registerProvider(ticktickProvider);
}

export type { AgendaProvider, ProviderDescriptor } from "./provider";
export type {
  ConnectionResult,
  ProviderContext,
  RemoteCollection,
  SyncInput,
  SyncPage,
} from "../types";
