-- ============================================================
-- 025: 端末登録・ロック解除・管理者ロール・監査ログ
--
-- 目的:
--   フォークリフトロック＋登録済み端末による業務アクセス保護の土台。
--   ブラウザ単位の端末登録、一回限りの登録コード、解除セッション、
--   試行回数（5回失敗後は ID・パスワード解除へ切替。待機時間なし）、
--   管理者ロール、最小限の監査ログを追加する。
--
-- 前提:
--   019（app_allowed_users / is_app_user）が適用済みであること。
--   020（anon 遮断）は本 migration より前、または切替手順どおりに適用すること。
--
-- この migration でやること:
--   1) app_allowed_users.role を追加（デフォルトは staff。admin は明示設定のみ）
--   2) is_app_admin() を追加
--   3) registered_devices / device_registration_codes / device_unlock_sessions
--      auth_rate_limits / device_audit_logs を作成
--   4) 上記テーブルは service_role のみ（anon / authenticated は直接不可）
--
-- この migration でやらないこと:
--   既存業務データの削除・書き換え、在庫／予定テーブル構造の破壊的変更
--
-- 戻す場合: supabase/rollback/025_rollback.sql
-- 実行: 本番は運用者が手動。再実行しても結果は同じ（冪等）。
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.app_allowed_users') IS NULL THEN
    RAISE EXCEPTION '019（app_allowed_users）が未適用です。先に 019 を適用してください。';
  END IF;
  IF to_regprocedure('public.is_app_user()') IS NULL THEN
    RAISE EXCEPTION '019（is_app_user）が未適用です。先に 019 を適用してください。';
  END IF;
END $$;

-- ------------------------------------------------------------
-- 1. 管理者ロール（デフォルトは staff。勝手に admin にしない）
-- ------------------------------------------------------------
ALTER TABLE public.app_allowed_users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'staff';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'app_allowed_users_role_check'
  ) THEN
    ALTER TABLE public.app_allowed_users
      ADD CONSTRAINT app_allowed_users_role_check
      CHECK (role IN ('admin', 'staff'));
  END IF;
END $$;

COMMENT ON COLUMN public.app_allowed_users.role IS
  'admin=管理者（明示承認のみ） / staff=一般。新規行のデフォルトは staff。';

CREATE OR REPLACE FUNCTION public.is_app_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.app_allowed_users AS a
    WHERE a.user_id = uid
      AND a.is_active = true
      AND a.role = 'admin'
  );
END;
$$;

COMMENT ON FUNCTION public.is_app_admin() IS
  '現在の auth.uid() が app_allowed_users で role=admin かつ is_active のとき true。';

REVOKE ALL ON FUNCTION public.is_app_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_app_admin() TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 2. 登録済み端末
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.registered_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  ownership_type TEXT NOT NULL
    CHECK (ownership_type IN ('personal', 'shared')),
  -- 個人端末は必須、共用端末は NULL。文字列として先頭0を保持する
  external_line_number TEXT NULL,
  device_type TEXT NOT NULL
    CHECK (device_type IN ('smartphone', 'tablet', 'pc', 'other')),
  device_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  -- 連続不正解回数。UNLOCK_MAX_ATTEMPTS（既定5）以上で ID・パスワード解除必須
  failed_unlock_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (failed_unlock_attempts >= 0),
  -- 互換用。イラスト解除の「5分待機」には使わない（パスワード切替方式）
  locked_until TIMESTAMPTZ NULL,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  registered_by UUID NULL REFERENCES auth.users (id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by UUID NULL REFERENCES auth.users (id) ON DELETE SET NULL,
  revoked_reason TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT registered_devices_personal_requires_line
    CHECK (
      ownership_type <> 'personal'
      OR (external_line_number IS NOT NULL AND btrim(external_line_number) <> '')
    ),
  CONSTRAINT registered_devices_shared_requires_label
    CHECK (
      ownership_type <> 'shared'
      OR btrim(device_label) <> ''
    )
);

CREATE INDEX IF NOT EXISTS registered_devices_external_line_idx
  ON public.registered_devices (external_line_number)
  WHERE external_line_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS registered_devices_status_expires_idx
  ON public.registered_devices (status, expires_at);

COMMENT ON TABLE public.registered_devices IS
  'ブラウザ単位の登録端末。トークン平文は保存せず token_hash のみ。';

COMMENT ON COLUMN public.registered_devices.failed_unlock_attempts IS
  'イラスト解除の連続失敗回数。閾値到達後は ID・パスワード解除必須（待機時間なし）。';

COMMENT ON COLUMN public.registered_devices.locked_until IS
  '互換用。イラスト解除の時間ロックには使用しない。';

DROP TRIGGER IF EXISTS registered_devices_set_updated_at ON public.registered_devices;
CREATE TRIGGER registered_devices_set_updated_at
  BEFORE UPDATE ON public.registered_devices
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

-- ------------------------------------------------------------
-- 3. 登録用認証コード（一回限り・ハッシュのみ）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_registration_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash TEXT NOT NULL UNIQUE,
  code_hint TEXT NOT NULL DEFAULT '',
  ownership_type TEXT NOT NULL
    CHECK (ownership_type IN ('personal', 'shared')),
  external_line_number TEXT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  -- QR プリフィル用。平文コードは保存しない。URL にも平文コードを載せない
  device_type TEXT NULL
    CHECK (
      device_type IS NULL
      OR device_type IN ('smartphone', 'tablet', 'pc', 'other')
    ),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  used_device_id UUID NULL REFERENCES public.registered_devices (id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT device_registration_codes_personal_requires_line
    CHECK (
      ownership_type <> 'personal'
      OR (external_line_number IS NOT NULL AND btrim(external_line_number) <> '')
    ),
  CONSTRAINT device_registration_codes_shared_requires_label
    CHECK (
      ownership_type <> 'shared'
      OR btrim(device_label) <> ''
    )
);

-- 既存適用済み環境向け（未適用なら CREATE で含まれる）
ALTER TABLE public.device_registration_codes
  ADD COLUMN IF NOT EXISTS device_type TEXT NULL;

CREATE INDEX IF NOT EXISTS device_registration_codes_expires_idx
  ON public.device_registration_codes (expires_at)
  WHERE used_at IS NULL AND revoked_at IS NULL;

COMMENT ON TABLE public.device_registration_codes IS
  '管理者発行の一回限り登録コード。平文は保存しない。';

-- ------------------------------------------------------------
-- 4. ロック解除セッション（タブ単位・短命）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_unlock_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id UUID NOT NULL REFERENCES public.registered_devices (id) ON DELETE CASCADE,
  session_token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  idle_expires_at TIMESTAMPTZ NOT NULL,
  absolute_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS device_unlock_sessions_device_idx
  ON public.device_unlock_sessions (device_id)
  WHERE revoked_at IS NULL;

COMMENT ON TABLE public.device_unlock_sessions IS
  'フォークリフト解除後の一時セッション。Cookie には載せず、クライアントはメモリ保持。';

-- ------------------------------------------------------------
-- 5. レート制限（登録コード試行など・Serverless 対応）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  rate_key TEXT PRIMARY KEY,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ NULL
);

COMMENT ON TABLE public.auth_rate_limits IS
  '認証関連の試行回数制限（IP／外線番号など）。';

-- ------------------------------------------------------------
-- 6. 監査ログ（最小限・秘密情報を入れない）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  actor_user_id UUID NULL REFERENCES auth.users (id) ON DELETE SET NULL,
  device_id UUID NULL REFERENCES public.registered_devices (id) ON DELETE SET NULL,
  external_line_number TEXT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS device_audit_logs_created_at_idx
  ON public.device_audit_logs (created_at DESC);

COMMENT ON TABLE public.device_audit_logs IS
  '端末登録・解除・コード発行などの最小限の監査ログ。コード平文・座標は含めない。';

-- ------------------------------------------------------------
-- 7. 権限：service_role のみ（ブラウザから直接触れない）
-- ------------------------------------------------------------
ALTER TABLE public.registered_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registered_devices FORCE ROW LEVEL SECURITY;
ALTER TABLE public.device_registration_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_registration_codes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.device_unlock_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_unlock_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limits FORCE ROW LEVEL SECURITY;
ALTER TABLE public.device_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_audit_logs FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.registered_devices FROM PUBLIC;
REVOKE ALL ON TABLE public.registered_devices FROM anon, authenticated;
GRANT ALL ON TABLE public.registered_devices TO service_role;

REVOKE ALL ON TABLE public.device_registration_codes FROM PUBLIC;
REVOKE ALL ON TABLE public.device_registration_codes FROM anon, authenticated;
GRANT ALL ON TABLE public.device_registration_codes TO service_role;

REVOKE ALL ON TABLE public.device_unlock_sessions FROM PUBLIC;
REVOKE ALL ON TABLE public.device_unlock_sessions FROM anon, authenticated;
GRANT ALL ON TABLE public.device_unlock_sessions TO service_role;

REVOKE ALL ON TABLE public.auth_rate_limits FROM PUBLIC;
REVOKE ALL ON TABLE public.auth_rate_limits FROM anon, authenticated;
GRANT ALL ON TABLE public.auth_rate_limits TO service_role;

REVOKE ALL ON TABLE public.device_audit_logs FROM PUBLIC;
REVOKE ALL ON TABLE public.device_audit_logs FROM anon, authenticated;
GRANT ALL ON TABLE public.device_audit_logs TO service_role;

COMMIT;

DO $$
BEGIN
  RAISE NOTICE '025: 端末認証テーブルと is_app_admin() を追加しました（既存業務データは変更していません）。';
END $$;

NOTIFY pgrst, 'reload schema';
