-- ============================================================
-- 019: アプリ許可ユーザー表 + 判定関数 is_app_user()
--
-- 目的:
--   Supabase Auth 導入に備え、「会社が許可したアカウント」だけを
--   後続の RLS / API で参照できるようにする。
--
-- この migration でやること:
--   1. public.app_allowed_users を作成
--   2. updated_at 自動更新（既存の汎用トリガー関数を再利用）
--   3. is_app_user() を作成（許可かつ is_active のときだけ true）
--   4. app_allowed_users の RLS / 権限（anon・authenticated は直接操作不可）
--
-- この migration でやらないこと（後続 020）:
--   - 既存業務テーブルの RLS 変更
--   - anon 権限の剥奪
--   - 既存 RPC の変更
--
-- 管理者による登録・停止は当面 Supabase Dashboard / SQL Editor
-- （service_role / 特権）で行う。一般向け管理画面は作らない。
--
-- 実行: Supabase SQL Editor で本ファイルを実行（本番適用は運用者が実施）
-- 再実行: 冪等（IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS）
-- ============================================================

-- ------------------------------------------------------------
-- 0. updated_at 用の汎用トリガー関数（既存があれば同一内容で置換）
--    products / shelves 等で使っている zaiko_web_update_updated_at_column を再利用
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.zaiko_web_update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------
-- 1. 許可ユーザー表
--    メール・パスワードは auth.users 側のみ。ここでは管理用表示名と有効フラグだけ持つ。
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_allowed_users (
  user_id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT app_allowed_users_display_name_not_blank
    CHECK (btrim(display_name) <> '')
);

COMMENT ON TABLE public.app_allowed_users IS
  'アプリ利用を許可する Auth ユーザー。登録・停止は管理者が Dashboard / SQL で行う。';
COMMENT ON COLUMN public.app_allowed_users.user_id IS
  'auth.users.id。ユーザー削除時は CASCADE で許可行も消える。';
COMMENT ON COLUMN public.app_allowed_users.display_name IS
  '管理用の呼び名（例: 管理者用 / 事務所用 / iPad用）。ログインIDではない。';
COMMENT ON COLUMN public.app_allowed_users.is_active IS
  'false にするとアプリ利用を停止（Auth ユーザー自体は残せる）。';

DROP TRIGGER IF EXISTS app_allowed_users_set_updated_at ON public.app_allowed_users;
CREATE TRIGGER app_allowed_users_set_updated_at
  BEFORE UPDATE ON public.app_allowed_users
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

-- ------------------------------------------------------------
-- 2. 許可ユーザー判定
--    SECURITY DEFINER: RLS 未設定・再帰を避け、search_path を固定して表を読む。
--    呼び出し元の権限では app_allowed_users を読めない想定でも判定できる。
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_app_user()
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
  );
END;
$$;

COMMENT ON FUNCTION public.is_app_user() IS
  '現在の auth.uid() が app_allowed_users にあり is_active のとき true。未ログイン・未登録・無効は false。';

REVOKE ALL ON FUNCTION public.is_app_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_app_user() TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 3. RLS: ポリシーを付けない = anon / authenticated は行に触れない
--    書き込み・自己登録・有効化・他人の変更はすべて拒否。
--    管理操作は RLS をバイパスする service_role（Dashboard / SQL）で行う。
-- ------------------------------------------------------------
ALTER TABLE public.app_allowed_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_allowed_users FORCE ROW LEVEL SECURITY;

-- 将来のポリシー追加に備え、同名があれば削除（現状はポリシーなしで全面拒否）
DROP POLICY IF EXISTS "app_allowed_users_select_own" ON public.app_allowed_users;
DROP POLICY IF EXISTS "app_allowed_users_allow_all" ON public.app_allowed_users;

REVOKE ALL ON TABLE public.app_allowed_users FROM PUBLIC;
REVOKE ALL ON TABLE public.app_allowed_users FROM anon, authenticated;
GRANT ALL ON TABLE public.app_allowed_users TO service_role;

DO $$
BEGIN
  RAISE NOTICE '019: app_allowed_users / is_app_user() を作成しました（既存業務 RLS・RPC・anon 権限は未変更）。';
END $$;
