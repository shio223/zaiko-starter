-- ============================================================
-- 028: BFF 完了後のブラウザ直接アクセス遮断（authenticated 含む）
--
-- 目的:
--   020 は anon を遮断するが、旧業務アカウント（authenticated + is_app_user）
--   による PostgREST 直接アクセスは残る。フェーズ5で全業務を BFF 化した後、
--   ブラウザ／任意クライアントからのテーブル・RPC 直接操作を封じる。
--
-- 前提:
--   - 019（is_app_user）適用済み
--   - 020（anon 遮断）適用済み（未適用なら先に 020）
--   - アプリが業務データをすべて BFF（service_role）経由で扱うこと
--   - KEYENCE 取込 API は service_role のため影響なし
--
-- この migration でやること:
--   1) 業務テーブルの authenticated / anon 権限を REVOKE
--   2) 業務 RPC の EXECUTE を service_role のみに限定
--      （is_app_user / is_app_admin はログイン判定用に authenticated 維持）
--   3) 追加でできたスケジュール関連テーブルも同様に遮断
--
-- この migration でやらないこと:
--   テーブル構造・データの削除、端末認証テーブルの変更、
--   Storage bucket の作成／公開設定変更（別手順）
--
-- ★ 適用順序（重要）:
--   1) BFF 移行済みコードをデプロイし動作確認
--   2) 020 適用（まだなら）
--   3) 本 028 を適用
--   4) DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1（旧ログイン迂回停止）は別判断
--
-- 戻す場合: supabase/rollback/028_rollback.sql
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.is_app_user()') IS NULL THEN
    RAISE EXCEPTION '019（is_app_user）が未適用です。先に 019 を適用してください。';
  END IF;
END $$;

-- ------------------------------------------------------------
-- 1) 業務テーブル: anon / authenticated から権限剥奪（service_role のみ）
-- ------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'products',
    'shelves',
    'stock_movements',
    'inventory_counts',
    'inventory_count_lines',
    'inventory_transactions',
    'handheld_import_logs',
    'handheld_import_log_lines',
    'unregistered_entries',
    'schedule_members',
    'schedules',
    'schedule_assignments',
    'schedule_emergencies',
    'schedule_emergency_assignments',
    'schedule_day_off_requests',
    'schedule_day_notes',
    'paper_scans'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE NOTICE 'skip missing table public.%', t;
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- 2) 業務 RPC: service_role のみ（ログイン判定 RPC は除く）
-- ------------------------------------------------------------
DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.get_monthly_movement_months()',
    'public.get_monthly_movements(text, text, text)',
    'public.save_schedule(uuid, jsonb, uuid[])',
    'public.set_schedule_returned(uuid, boolean)',
    'public.apply_inventory_transaction(uuid, text, numeric, text, text, text, timestamptz)',
    'public.apply_inventory_transaction_by_part_number(text, text, numeric, text, text, text, timestamptz)',
    'public.complete_inventory_count(uuid, text, text, text)',
    'public.save_day_off_requests(date, uuid[])',
    'public.save_schedule_day_note(date, text)',
    'public.start_schedule_emergency(uuid)',
    'public.save_schedule_emergency(uuid, jsonb, uuid[])',
    'public.set_schedule_emergency_returned(uuid, boolean)',
    'public.cancel_schedule_emergency(uuid)',
    'public.save_scanned_schedule(uuid, jsonb, uuid[])'
  ]
  LOOP
    IF to_regprocedure(sig) IS NULL THEN
      RAISE NOTICE 'skip missing function %', sig;
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', sig);
  END LOOP;
END $$;

-- ログイン／管理者判定は Auth クライアントから必要なので維持
DO $$
BEGIN
  IF to_regprocedure('public.is_app_user()') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.is_app_user() FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.is_app_user() TO authenticated, service_role';
  END IF;
  IF to_regprocedure('public.is_app_admin()') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.is_app_admin() FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.is_app_admin() TO authenticated, service_role';
  END IF;
END $$;

COMMIT;
