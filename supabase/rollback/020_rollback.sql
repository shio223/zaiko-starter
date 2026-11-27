-- ============================================================
-- 020 ロールバック: anon を含む全許可（020 適用前の状態）に戻す
--
-- 注意: これは「未認証でも DB を直接読み書きできる」旧状態に戻す緊急用。
--       020 適用後に画面・API が動かなくなった場合のみ実行し、原因を直したら
--       再度 020 を適用すること。
--
-- 戻すもの: 020 で変更したポリシー・テーブル権限・関数の EXECUTE 権限（010/011/012/016/018 相当）
-- 戻さないもの: データ、テーブル構造、016〜019 の内容
-- 実行: Supabase SQL Editor
-- ============================================================

BEGIN;

-- 1-a) 読み書きテーブル: 旧ポリシー（全ロール全許可）と anon 権限を復元
DO $$
DECLARE
  r record;
  p record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('products',              'zaiko_web_allow_all'),
      ('shelves',               'zaiko_web_shelves_allow_all'),
      ('stock_movements',       'zaiko_web_stock_movements_allow_all'),
      ('inventory_counts',      'zaiko_web_inventory_counts_allow_all'),
      ('inventory_count_lines', 'zaiko_web_inventory_count_lines_allow_all'),
      ('schedule_members',      'schedule_members_allow_all'),
      ('schedules',             'schedules_allow_all'),
      ('schedule_assignments',  'schedule_assignments_allow_all')
    ) AS v(tbl, pol)
  LOOP
    FOR p IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, r.tbl);
    END LOOP;
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (true) WITH CHECK (true)', r.pol, r.tbl
    );
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO anon, authenticated', r.tbl
    );
  END LOOP;
END $$;

-- 1-b) 参照のみテーブル: 旧 SELECT ポリシーと anon の SELECT を復元
DO $$
DECLARE
  r record;
  p record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('inventory_transactions',      'zaiko_web_inventory_transactions_select'),
      ('handheld_import_logs',        'zaiko_web_handheld_import_logs_select'),
      ('handheld_import_log_lines',   'zaiko_web_handheld_import_log_lines_select'),
      ('unregistered_entries',        'zaiko_web_unregistered_entries_select')
    ) AS v(tbl, pol)
  LOOP
    FOR p IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, r.tbl);
    END LOOP;
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT USING (true)', r.pol, r.tbl
    );
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO anon, authenticated', r.tbl);
  END LOOP;
END $$;

-- 2) 画面から呼ぶ RPC: anon の EXECUTE を復元（011 / 016 / 018 相当）
GRANT EXECUTE ON FUNCTION public.get_monthly_movement_months() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_monthly_movements(text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_schedule(uuid, jsonb, uuid[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_schedule_returned(uuid, boolean) TO anon, authenticated, service_role;

-- 3) 在庫変更 RPC: authenticated の EXECUTE を復元（009 / 010 / 012 相当。anon は付与しない）
GRANT EXECUTE ON FUNCTION public.apply_inventory_transaction(uuid, text, numeric, text, text, text, timestamptz)
  TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_inventory_transaction_by_part_number(text, text, numeric, text, text, text, timestamptz)
  TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_inventory_count(uuid, text, text, text)
  TO service_role, authenticated;

COMMIT;
