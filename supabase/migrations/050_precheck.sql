-- 050 適用前の読み取り確認。書き込みはしない。
SELECT
  to_regclass('public.smartpass_imports') AS imports,
  to_regclass('public.smartpass_items') AS items,
  to_regclass('public.smartpass_exclusions') AS exclusions,
  to_regprocedure('public.apply_smartpass_csv_import(jsonb)') AS import_fn,
  (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'smartpass_imports'
      AND column_name = 'updated_count'
  ) AS updated_count_column,
  (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'smartpass_imports'
      AND column_name = 'request_id'
  ) AS request_id_column,
  (SELECT COUNT(*) FROM public.products) AS product_count,
  (SELECT COALESCE(SUM(quantity), 0) FROM public.products) AS quantity_sum,
  (SELECT COALESCE(SUM(unit_price), 0) FROM public.products) AS unit_price_sum,
  (SELECT COALESCE(SUM(stock_amount), 0) FROM public.products) AS stock_amount_sum,
  (SELECT COUNT(*) FROM public.smartpass_items) AS catalog_rows,
  (SELECT COUNT(*) FROM public.smartpass_imports) AS import_rows,
  (SELECT COUNT(*) FROM public.smartpass_exclusions) AS exclusion_rows;
