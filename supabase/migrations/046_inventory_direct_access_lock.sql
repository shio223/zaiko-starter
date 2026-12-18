-- 在庫関連テーブルと在庫RPCの直接アクセスを遮断する。
-- 020 と 028 は再適用しない。スケジュール、端末、製品の行・数量・単価は変更しない。
-- 画面とBT-600は既に端末認証済みのBFF（service_role）経由なので、その経路は残す。
-- is_app_user / is_app_admin の権限は変えない。

BEGIN;

-- アプリが使う在庫9表。
-- inventory_items と inventory_histories は画面から未使用で行数0だが、
-- anon / authenticated に全権限があるため、同じ在庫遮断に含める。
DO $$
DECLARE
  t text;
  pol record;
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
    'inventory_items',
    'inventory_histories'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE EXCEPTION '在庫テーブル public.% がありません。', t;
    END IF;

    FOR pol IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = t
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
    END LOOP;

    EXECUTE format(
      'REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',
      t
    );
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- 在庫を読む・書くRPC。045 の apply_handheld_stock_line が既にあれば同時に閉じる。
-- トリガー関数は予定や端末の更新時刻にも使われるため、ここでは権限を変えない。
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'apply_inventory_transaction',
        'apply_inventory_transaction_by_part_number',
        'complete_inventory_count',
        'get_monthly_movements',
        'get_monthly_movement_months',
        'apply_handheld_stock_line'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.apply_inventory_transaction(
  uuid, text, numeric, text, text, text, timestamptz
) IS
  '入出庫。SECURITY DEFINER、search_path=public、動的SQLなし。実行は service_role のみ。';

COMMENT ON FUNCTION public.apply_inventory_transaction_by_part_number(
  text, text, numeric, text, text, text, timestamptz
) IS
  '品番指定の入出庫。SECURITY DEFINER、search_path=public。実行は service_role のみ。';

COMMENT ON FUNCTION public.complete_inventory_count(uuid, text, text, text) IS
  '棚卸確定。SECURITY DEFINER、search_path=public。実行は service_role のみ。製品行の削除はしない。';

COMMIT;

NOTIFY pgrst, 'reload schema';
