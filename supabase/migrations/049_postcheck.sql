-- 049 適用後確認（読み取りのみ）
-- 049 を適用した直後はカタログ0件。CSV取り込み後は登録対象3,991件。
-- 在庫の件数・数量・単価・在庫金額は、事前確認で控えた数値と同じであること。

BEGIN;
SET LOCAL default_transaction_read_only = on;

SELECT
  COUNT(*)::bigint AS product_count,
  COALESCE(SUM(quantity), 0) AS quantity_sum,
  COALESCE(SUM(unit_price), 0) AS unit_price_sum,
  COALESCE(SUM(stock_amount), 0) AS stock_amount_sum
FROM public.products;

SELECT
  c.relname,
  c.relrowsecurity AS rls
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('smartpass_imports', 'smartpass_items', 'smartpass_exclusions')
ORDER BY c.relname;

SELECT
  grantee,
  table_name,
  privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('smartpass_imports', 'smartpass_items', 'smartpass_exclusions')
  AND grantee IN ('anon', 'authenticated', 'PUBLIC', 'service_role')
ORDER BY table_name, grantee, privilege_type;

SELECT
  conname
FROM pg_constraint
WHERE conrelid = 'public.smartpass_items'::regclass
  AND contype = 'u';

SELECT
  COUNT(*)::bigint AS catalog_rows,
  COUNT(*) FILTER (WHERE standard_amount IS NOT NULL)::bigint AS filled_standard_amount,
  COUNT(*) FILTER (WHERE order_amount IS NOT NULL)::bigint AS filled_order_amount,
  COUNT(*) FILTER (
    WHERE parent_part_number = ''
       OR model_number = ''
       OR model_name = ''
  )::bigint AS blank_rows
FROM public.smartpass_items;

SELECT COUNT(*)::bigint AS exclusion_rows
FROM public.smartpass_exclusions;

ROLLBACK;
