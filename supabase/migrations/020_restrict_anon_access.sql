-- ============================================================
-- 020: 未認証（anon）による DB 直接アクセスの遮断（必要最小限）
--
-- 目的:
--   anon キーはブラウザに配信されるため、誰でも取得できる。
--   これまで各テーブルは「anon 含め全許可（USING (true)）」だったため、
--   ログインしていなくても REST 経由で読み書きできた。
--   本 migration で「ログイン済み かつ is_app_user() = true」のみに絞る。
--
-- 変更内容:
--   1) 業務テーブル 12 個: 既存ポリシーを全て削除し、
--      authenticated + is_app_user() のみ許可するポリシーに置換。anon の権限を剥奪。
--        読み書き: products, shelves, stock_movements, inventory_counts,
--                  inventory_count_lines, schedule_members, schedules, schedule_assignments
--        参照のみ: inventory_transactions, handheld_import_logs,
--                  handheld_import_log_lines, unregistered_entries
--   2) 画面から呼ぶ RPC の anon EXECUTE を剥奪
--        get_monthly_movement_months, get_monthly_movements,
--        save_schedule, set_schedule_returned
--      （いずれも SECURITY INVOKER のため、テーブル側の RLS がそのまま効く）
--   3) 在庫を直接変更する RPC は service_role のみに限定（API 経由専用）
--        apply_inventory_transaction, apply_inventory_transaction_by_part_number,
--        complete_inventory_count
--      （呼び出しは Next.js API の service_role のみ。画面から直接は呼ばない）
--
-- 変更しないもの:
--   既存テーブルの構造・データ、RPC の本体、016〜019 の内容、app_allowed_users、is_app_user()
--   service_role は RLS をバイパスするため KEYENCE 取込・入出庫 API は影響を受けない。
--
-- ★ 適用順序（重要）:
--   必ず「新しいコード（ログイン必須版）を本番へデプロイして動作確認」した後に実行する。
--   旧コードは未ログイン（anon）で DB を直接呼ぶため、先に本 migration を流すと旧画面が動かなくなる。
--
-- 前提: 019（is_app_user）が適用済みであること。
-- 戻す場合: supabase/rollback/020_rollback.sql
-- 実行: Supabase SQL Editor（1回のみ。再実行しても結果は同じ）
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.is_app_user()') IS NULL THEN
    RAISE EXCEPTION '019（is_app_user）が未適用です。先に 019 を適用してください。';
  END IF;
END $$;

-- ------------------------------------------------------------
-- 1-a) 読み書きテーブル: authenticated + is_app_user() のみ
-- ------------------------------------------------------------
DO $$
DECLARE
  t text;
  p record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'products',
    'shelves',
    'stock_movements',
    'inventory_counts',
    'inventory_count_lines',
    'schedule_members',
    'schedules',
    'schedule_assignments'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE EXCEPTION 'テーブル public.% がありません。', t;
    END IF;

    FOR p IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated ' ||
      'USING ((SELECT public.is_app_user())) WITH CHECK ((SELECT public.is_app_user()))',
      'app_user_all', t
    );
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', t
    );
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- 1-b) 参照のみテーブル: authenticated + is_app_user() の SELECT のみ
--      （INSERT/UPDATE/DELETE は従来どおり service_role / SECURITY DEFINER RPC のみ）
-- ------------------------------------------------------------
DO $$
DECLARE
  t text;
  p record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'inventory_transactions',
    'handheld_import_logs',
    'handheld_import_log_lines',
    'unregistered_entries'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE EXCEPTION 'テーブル public.% がありません。', t;
    END IF;

    FOR p IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated ' ||
      'USING ((SELECT public.is_app_user()))',
      'app_user_select', t
    );
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM authenticated', t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- 2) 画面から呼ぶ RPC: anon の EXECUTE を剥奪（authenticated は維持）
-- ------------------------------------------------------------
DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.get_monthly_movement_months()',
    'public.get_monthly_movements(text, text, text)',
    'public.save_schedule(uuid, jsonb, uuid[])',
    'public.set_schedule_returned(uuid, boolean)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NULL THEN
      RAISE EXCEPTION '関数 % がありません。', sig;
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', sig);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- 3) 在庫を直接変更する RPC: service_role のみ（API 専用）
-- ------------------------------------------------------------
DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.apply_inventory_transaction(uuid, text, numeric, text, text, text, timestamptz)',
    'public.apply_inventory_transaction_by_part_number(text, text, numeric, text, text, text, timestamptz)',
    'public.complete_inventory_count(uuid, text, text, text)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NULL THEN
      RAISE EXCEPTION '関数 % がありません。', sig;
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', sig);
  END LOOP;
END $$;

COMMIT;

-- ============================================================
-- 適用後の確認（読み取り専用。SQL Editor で実行）
--
-- (1) anon に残っているテーブル権限（0 行が正）
--   SELECT table_name, privilege_type FROM information_schema.role_table_grants
--   WHERE grantee = 'anon' AND table_schema = 'public';
--
-- (2) 業務テーブルのポリシー（全て TO authenticated / app_user_*）
--   SELECT tablename, policyname, roles, cmd FROM pg_policies
--   WHERE schemaname = 'public' ORDER BY tablename;
--
-- (3) 関数の実行権限（anon / authenticated が想定どおりか）
--   SELECT p.proname,
--          has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
--          has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public' AND p.proname IN (
--     'get_monthly_movement_months','get_monthly_movements','save_schedule',
--     'set_schedule_returned','apply_inventory_transaction',
--     'apply_inventory_transaction_by_part_number','complete_inventory_count');
--   期待: 前者 4 つは anon=false / auth=true、後者 3 つは anon=false / auth=false / service=true
-- ============================================================
