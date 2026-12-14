// 嘀嗒清单（dida365.com，中国区）适配器。官方 Open API 与 TickTick 国际版是
// 同一份协议的区域镜像，映射复用 task-openapi.ts，这里只放 dida365 文档口径：
//   - 文档 https://developer.dida365.com/docs#/openapi
//     （markdown https://developer.dida365.com/docs/openapi.md ，2026-11-12）
//   - 授权 https://dida365.com/oauth/authorize
//   - 令牌 POST https://dida365.com/oauth/token ，client_id/secret 走 Basic Auth
//   - 数据 https://api.dida365.com/open/v1
//   - scope 只有 tasks:read / tasks:write，只读只申请 tasks:read
//   - 文档未写 PKCE，也未写 refresh_token（grant_type 目前只有 authorization_code）
//   - 文档没有 GET /user。身份在 OAuth 回调里用清单成员 self=true 的 username
//   - GET /project 在带 offset/limit 时分页，缺省每页 200
//   - POST /task/completed 单次最多 200 条，无 offset
//   - 无日历事件、无增量游标、无 webhook
//   - isAllDay=true 的 dueDate 只落日期；remote_url 不编造
// 帮助中心说明滴答清单与 TickTick 账号数据不互通，所以这是独立 provider，
// 不复用 ticktick 的 client 与域名。

import { createTaskOpenApiProvider, DIDA365_PROJECT_PAGE_CAP, TICKTICK_MAX_TASKS_PER_SNAPSHOT } from "./task-openapi";

export { DIDA365_PROJECT_PAGE_CAP };

export const dida365Provider = createTaskOpenApiProvider({
  id: "dida365",
  label: "嘀嗒清单",
  apiBase: "https://api.dida365.com/open/v1",
  serviceName: "嘀嗒清单",
  // 官方 Open API 目录没有 /user。GET /project 是文档里的只读探测。
  pingPath: "/project",
  paginateProjects: true,
  abandonedIsCancelled: true,
  linkParentId: true,
  authNote: "OAuth 2.0 授权码流，只申请 tasks:read；client_id/secret 在 developer.dida365.com/manage 登记，代码不内置凭据",
  // 文档原文：Retrieves at most 200 tasks marked as completed。
  completedCap: 200,
  maxTasksPerSnapshot: TICKTICK_MAX_TASKS_PER_SNAPSHOT,
});
