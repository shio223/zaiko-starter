-- 043 事前確認（読み取りのみ）
-- 期待: チャット用の表・関数・バケットはまだ無い。端末表と storage RLS はある。
-- このファイルはデータを変更しない。

SELECT
  to_regclass('public.support_chat_operators') AS operators,
  to_regclass('public.support_chat_presence') AS presence,
  to_regclass('public.support_chat_messages') AS messages,
  to_regclass('public.support_chat_reactions') AS reactions,
  to_regclass('public.support_chat_reads') AS reads,
  to_regclass('public.registered_devices') AS registered_devices,
  to_regprocedure('public.support_chat_revoke_operator()') AS revoke_fn;

SELECT
  c.relrowsecurity AS storage_objects_rls
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'storage'
  AND c.relname = 'objects';

SELECT id, public
FROM storage.buckets
WHERE id = 'support-chat';

SELECT
  pol.polname,
  pol.polcmd,
  pg_get_expr(pol.polqual, pol.polrelid) AS using_expr,
  pg_get_expr(pol.polwithcheck, pol.polrelid) AS check_expr
FROM pg_policy AS pol
JOIN pg_class AS c ON c.oid = pol.polrelid
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'storage'
  AND c.relname = 'objects';

SELECT
  COUNT(*) FILTER (WHERE status = 'active')::bigint AS active_devices,
  COUNT(*) FILTER (WHERE status = 'revoked')::bigint AS revoked_devices,
  COUNT(*) FILTER (WHERE status = 'active' AND access_mode = 'schedule_display')::bigint AS display_devices,
  COUNT(*) FILTER (WHERE status = 'active' AND ownership_type = 'shared')::bigint AS shared_devices
FROM public.registered_devices;

SELECT
  has_function_privilege('anon', 'gen_random_uuid()', 'EXECUTE') AS anon_can_gen_uuid;
