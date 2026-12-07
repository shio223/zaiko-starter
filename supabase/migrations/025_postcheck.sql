-- ============================================================
-- 025 適用後確認（読み取り専用）
-- ============================================================

-- テーブル存在
SELECT to_regclass('public.registered_devices') AS registered_devices,
       to_regclass('public.device_registration_codes') AS device_registration_codes,
       to_regclass('public.device_unlock_sessions') AS device_unlock_sessions,
       to_regclass('public.auth_rate_limits') AS auth_rate_limits,
       to_regclass('public.device_audit_logs') AS device_audit_logs,
       to_regprocedure('public.is_app_admin()') AS is_app_admin;

-- role 列
SELECT column_name, column_default, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'app_allowed_users' AND column_name = 'role';

-- anon / authenticated に端末テーブル権限が無いこと（0行が正）
SELECT table_name, grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'registered_devices',
    'device_registration_codes',
    'device_unlock_sessions',
    'auth_rate_limits',
    'device_audit_logs'
  )
  AND grantee IN ('anon', 'authenticated')
ORDER BY table_name, grantee, privilege_type;

-- RLS 有効
SELECT relname, relrowsecurity, relforcerowsecurity
FROM pg_class
WHERE relname IN (
  'registered_devices',
  'device_registration_codes',
  'device_unlock_sessions',
  'auth_rate_limits',
  'device_audit_logs'
)
ORDER BY relname;
