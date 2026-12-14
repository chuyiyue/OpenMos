// TickTick 国际版适配器（P2）。端点与字段口径见 task-openapi.ts 的区域配置。
// 本文件只保留国际版配置，保证 ticktick 路径与 P2 行为一致：
//   - 授权 https://ticktick.com/oauth/authorize ，令牌 https://ticktick.com/oauth/token
//   - 数据 https://api.ticktick.com/open/v1
//   - 发现不带分页参数；连接探测 GET /open/v1/user
//   - 官方文档未写 PKCE；令牌端点 Basic Auth；只申请 tasks:read
// 实现与嘀嗒清单共用 createTaskOpenApiProvider，不复制第二份映射代码。

import { createTaskOpenApiProvider, TICKTICK_MAX_TASKS_PER_SNAPSHOT } from "./task-openapi";

export { TICKTICK_MAX_TASKS_PER_SNAPSHOT };

export const ticktickProvider = createTaskOpenApiProvider({
  id: "ticktick",
  label: "TickTick（滴答清单）",
  apiBase: "https://api.ticktick.com/open/v1",
  serviceName: "TickTick",
  pingPath: "/user",
  paginateProjects: false,
  abandonedIsCancelled: false,
  linkParentId: false,
  authNote: "OAuth 2.0 授权码流，只申请 tasks:read 只读授权；client_id/secret 在 developer.ticktick.com/manage 注册后由管理员在面板登记，代码不内置凭据",
  completedCap: 200,
  maxTasksPerSnapshot: TICKTICK_MAX_TASKS_PER_SNAPSHOT,
});
