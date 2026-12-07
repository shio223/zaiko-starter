-- ============================================================
-- 025 適用前確認（読み取り専用）
-- ============================================================

-- 019 があること
SELECT to_regclass('public.app_allowed_users') AS app_allowed_users,
       to_regprocedure('public.is_app_user()') AS is_app_user;

-- 020 の適用状況（anon に業務テーブル権限が残っていないか）
SELECT table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'anon' AND table_schema = 'public'
ORDER BY table_name, privilege_type;

-- 025 テーブルがまだ無いこと（再適用前の確認）
SELECT to_regclass('public.registered_devices') AS registered_devices,
       to_regclass('public.device_registration_codes') AS device_registration_codes,
       to_regclass('public.device_unlock_sessions') AS device_unlock_sessions;
