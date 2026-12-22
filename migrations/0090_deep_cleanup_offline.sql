-- 已下线功能的残表清理。只删不再被任何代码读写的表，不动现行数据。
--
-- proxy_nodes / proxy_subscriptions：「代理」页早已改为 MiSub 瘦客户端，
--   节点与订阅只存在于 misub_snapshots，这两张表自 0029 起就没有读写方。
-- misub_subscription_nodes：MiSub 单连接时代的机场订阅明细，现行代码只同步
--   连接快照（misub_snapshots）；misub_sweep 也不再逐订阅拉取。
-- caldav_devices：0006 里为二期 CalDAV 预留的设备密码表，从未写入；CalDAV 最终
--   由 agenda 的 caldav 适配器实现，凭据存在 agenda_accounts。
-- oauth_connections：0073 前的「OAuth 连接」模型残表，被 oauth_apps 取代。
--
-- 审计事实源（vault_access_log / cloudmail_audit / user_ops 等）与授权数据
-- （agents / oauth_apps / cloudmail_grants）一律保留。

DROP TABLE IF EXISTS proxy_nodes;
DROP TABLE IF EXISTS proxy_subscriptions;
DROP TABLE IF EXISTS misub_subscription_nodes;
DROP TABLE IF EXISTS caldav_devices;
DROP TABLE IF EXISTS oauth_connections;
