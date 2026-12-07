-- ============================================================
-- 025 ロールバック
-- 端末認証関連テーブルと is_app_admin / role 列を取り除く。
-- 既存の在庫・予定データは変更しない。
-- ============================================================

BEGIN;

DROP TABLE IF EXISTS public.device_audit_logs CASCADE;
DROP TABLE IF EXISTS public.auth_rate_limits CASCADE;
DROP TABLE IF EXISTS public.device_unlock_sessions CASCADE;
DROP TABLE IF EXISTS public.device_registration_codes CASCADE;
DROP TABLE IF EXISTS public.registered_devices CASCADE;

DROP FUNCTION IF EXISTS public.is_app_admin();

ALTER TABLE public.app_allowed_users
  DROP CONSTRAINT IF EXISTS app_allowed_users_role_check;

ALTER TABLE public.app_allowed_users
  DROP COLUMN IF EXISTS role;

COMMIT;

NOTIFY pgrst, 'reload schema';
