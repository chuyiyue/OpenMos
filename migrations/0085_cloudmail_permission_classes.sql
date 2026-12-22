-- CloudMail 授权矩阵改四分类（只读账号邮箱 / 只读管理员全部邮件 / 编辑普通用户 /
-- 编辑-管理员权限）。存储照旧是逐操作授权（cloudmail_grants.operation），分类只是
-- 面板口径、保存时由管理端展开；执行层校验不看分类，所以这里不建分类表。
--
-- 这步迁移只做地址规范化，不动授权：旧的 list_email:full / list_all_email:full
-- 原样保留（执行层仍然认它们），正文「跟随只读分类」由管理端在下次保存时按分类
-- 展开，迁移本身不新增、也不删除任何一条授权——不存在迁移后多出或少了正文。
--
-- 地址：http:// 前缀改 https（规范化本来也只接受 HTTPS），结尾补 /api。旧数据是
-- 完整地址，所以这里写死这两种形态，不用 SQL 做通用截断（D1 方言没有 rtrim(x, 子串)）。
UPDATE cloudmail_connections
   SET base = replace(base, 'http://', 'https://') || '/api'
 WHERE lower(substr(base, 1, 7)) = 'http://'
   AND base NOT LIKE '%/api';

UPDATE cloudmail_connections
   SET base = replace(base, 'http://', 'https://')
 WHERE lower(substr(base, 1, 7)) = 'http://';

UPDATE cloudmail_connections
   SET base = substr(base, 1, length(base) - 1)
 WHERE base LIKE '%/'
   AND base NOT LIKE '%/api';

UPDATE cloudmail_connections
   SET base = base || '/api'
 WHERE base NOT LIKE '%/api';
