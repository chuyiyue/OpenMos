-- 删除应用功能残留表与 MCP OAuth 授权服务器整套表（Roye 2026-12-26 批准）。
-- 删前盘点：apps 1 行、oauth_clients 317 行（仅动态注册记录）、
-- oauth_audit 317 行（仅 client_register）、oauth_apps/oauth_tokens/
-- oauth_authorization_codes/cloudmail_oauth_links 均为 0 行，无活消费者。
-- Agenda OAuth 客户端（agenda_oauth_*）与 GitHub 登录不受影响。
DROP TABLE IF EXISTS cloudmail_oauth_links;
DROP TABLE IF EXISTS oauth_authorization_codes;
DROP TABLE IF EXISTS oauth_tokens;
DROP TABLE IF EXISTS oauth_apps;
DROP TABLE IF EXISTS oauth_audit;
DROP TABLE IF EXISTS oauth_clients;
DROP TABLE IF EXISTS apps;
