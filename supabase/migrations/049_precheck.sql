-- 049 事前確認（読み取りのみ）
-- SmartPassの表はまだ無いこと、在庫の件数と金額が記録できることを見る。
-- このファイルはデータを変更しない。結果の4つの数値を控えて、適用後と比べる。

BEGIN;
SET LOCAL default_transaction_read_only = on;

SELECT
  to_regclass('public.smartpass_imports') AS smartpass_imports,
  to_regclass('public.smartpass_items') AS smartpass_items,
  to_regclass('public.smartpass_exclusions') AS smartpass_exclusions,
  to_regprocedure('public.zaiko_web_update_updated_at_column()') AS updated_at_fn;

SELECT
  COUNT(*)::bigint AS product_count,
  COALESCE(SUM(quantity), 0) AS quantity_sum,
  COALESCE(SUM(unit_price), 0) AS unit_price_sum,
  COALESCE(SUM(stock_amount), 0) AS stock_amount_sum
FROM public.products;

SELECT
  COUNT(*) FILTER (WHERE supplier = '0802')::bigint AS supplier_0802,
  COUNT(*) FILTER (WHERE supplier = '802')::bigint AS supplier_802,
  COUNT(*) FILTER (WHERE supplier = '０８０２')::bigint AS supplier_fullwidth_0802
FROM public.products;

ROLLBACK;
