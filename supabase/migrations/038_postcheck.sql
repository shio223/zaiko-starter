-- ============================================================
-- 038 事後確認（読み取りのみ）
-- ============================================================

SELECT
  to_regclass('public.app_announcements') AS app_announcements,
  to_regclass('public.app_announcement_targets') AS app_announcement_targets,
  to_regclass('public.app_announcement_acks') AS app_announcement_acks,
  to_regprocedure(
    'public.create_app_announcement(text, text, text, timestamp with time zone, uuid, jsonb)'
  ) IS NOT NULL AS create_app_announcement_rpc,
  to_regprocedure(
    'public.ack_app_announcement(uuid, uuid)'
  ) IS NOT NULL AS ack_app_announcement_rpc;

SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'app_announcements'
  AND column_name IN ('recipient_count', 'target_mode', 'status', 'expires_at')
ORDER BY column_name;

SELECT c.relname AS table_name, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'app_announcements',
    'app_announcement_targets',
    'app_announcement_acks'
  )
ORDER BY c.relname;

SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'app_announcements',
    'app_announcement_targets',
    'app_announcement_acks'
  )
  AND grantee IN ('anon', 'authenticated', 'service_role')
ORDER BY table_name, grantee, privilege_type;

SELECT
  p.proname AS function_name,
  COALESCE(r.rolname, 'PUBLIC') AS grantee
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a ON true
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND p.proname IN ('create_app_announcement', 'ack_app_announcement')
  AND a.privilege_type = 'EXECUTE'
ORDER BY p.proname, grantee;
