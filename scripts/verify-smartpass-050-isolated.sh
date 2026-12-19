#!/bin/bash
# 隔離したローカルDBだけで 050 を検証する。本番へは接続しない。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PG_BIN="/opt/homebrew/opt/postgresql@17/bin"
DUMP="/Users/shiota/Desktop/zaiko-backups/2026-12-19-pre-050/public-schema.dump"
WORKDIR="/tmp/zaiko-050-isolated"
PORT="55432"
DATA="$WORKDIR/data"
LOG="$WORKDIR/postgres.log"

if [[ ! -f "$DUMP" ]]; then
  echo "backup dump not found: $DUMP" >&2
  exit 1
fi

rm -rf "$WORKDIR"
mkdir -p "$WORKDIR"
"$PG_BIN/initdb" -D "$DATA" --locale=en_US.UTF-8 -E UTF-8 >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA" -l "$LOG" -o "-p $PORT -k $WORKDIR" start >/dev/null

cleanup() {
  "$PG_BIN/pg_ctl" -D "$DATA" stop >/dev/null 2>&1 || true
}
trap cleanup EXIT

PSQL=("$PG_BIN/psql" -h "$WORKDIR" -p "$PORT" -d postgres -v ON_ERROR_STOP=1)

"${PSQL[@]}" <<'SQL'
CREATE ROLE postgres SUPERUSER;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
SQL

"$PG_BIN/pg_restore" -h "$WORKDIR" -p "$PORT" -d postgres --no-owner "$DUMP" >/tmp/zaiko-050-restore.log 2>&1 || true
CATALOG_COUNT="$("${PSQL[@]}" -Atc "SELECT COUNT(*) FROM public.smartpass_items;")"
PRODUCT_COUNT="$("${PSQL[@]}" -Atc "SELECT COUNT(*) FROM public.products;")"
if [[ "$CATALOG_COUNT" != "3991" || "$PRODUCT_COUNT" != "1678" ]]; then
  echo "restore incomplete products=$PRODUCT_COUNT catalog=$CATALOG_COUNT" >&2
  tail -n 40 /tmp/zaiko-050-restore.log >&2
  exit 1
fi

"${PSQL[@]}" -f "$ROOT/supabase/migrations/050_smartpass_csv_import.sql"

SQL_STAMP="$("${PSQL[@]}" -Atc "SELECT public.smartpass_catalog_stamp();")"
JS_STAMP="$(
  cd "$ROOT"
  node --experimental-strip-types --import ./scripts/smartpass-ts-loader.mjs -e '
    import { smartpassCatalogStamp } from "./src/lib/smartpass/catalog-store.ts";
    import { spawnSync } from "node:child_process";
    const psql = spawnSync("/opt/homebrew/opt/postgresql@17/bin/psql", [
      "-h", "/tmp/zaiko-050-isolated", "-p", "55432", "-d", "postgres", "-Atc",
      "SELECT parent_part_number, model_number, model_name, standard_amount, order_amount FROM public.smartpass_items"
    ], { encoding: "utf8" });
    if (psql.status !== 0) {
      console.error(psql.stderr);
      process.exit(1);
    }
    const rows = psql.stdout.replace(/\n$/, "").split("\n").filter(Boolean).map((line) => {
      const [parent_part_number, model_number, model_name, standard, order] = line.split("|");
      return {
        parent_part_number,
        model_number,
        model_name,
        standard_amount: standard === "" ? null : Number(standard),
        order_amount: order === "" ? null : Number(order),
      };
    });
    process.stdout.write(smartpassCatalogStamp(rows));
  '
)"
if [[ "$SQL_STAMP" != "$JS_STAMP" ]]; then
  echo "catalog stamp mismatch sql=$SQL_STAMP js=$JS_STAMP" >&2
  exit 1
fi
echo "catalog_stamp_match $SQL_STAMP"

"${PSQL[@]}" -f - <<'SQL'
-- 権限
SELECT
  has_function_privilege('anon', 'public.apply_smartpass_csv_import(jsonb)', 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', 'public.apply_smartpass_csv_import(jsonb)', 'EXECUTE') AS auth_exec,
  has_function_privilege('service_role', 'public.apply_smartpass_csv_import(jsonb)', 'EXECUTE') AS service_exec,
  has_function_privilege('public', 'public.apply_smartpass_csv_import(jsonb)', 'EXECUTE') AS public_exec;

DO $$
DECLARE
  v_stamp text;
  v_result jsonb;
  v_before_products text;
  v_after_products text;
  v_catalog integer;
  v_imports integer;
  v_exclusions integer;
  v_item uuid;
  v_product uuid;
BEGIN
  SELECT md5(string_agg(id::text || '|' || quantity::text || '|' || unit_price::text || '|' || stock_amount::text, E'\n' ORDER BY id))
    INTO v_before_products FROM public.products;

  -- 追加
  v_stamp := public.smartpass_catalog_stamp();
  v_result := public.apply_smartpass_csv_import(jsonb_build_object(
    'filename', 'isolated-new.csv',
    'source_row_count', 1,
    'unique_count', 1,
    'duplicate_count', 0,
    'request_id', '11111111-1111-4111-8111-111111111111',
    'catalog_stamp', v_stamp,
    'rows', jsonb_build_array(jsonb_build_object(
      'parent_part_number', 'ISO-NEW-001',
      'model_number', 'ISO-M-001',
      'model_name', '隔離追加',
      'standard_amount', 0,
      'order_amount', NULL,
      'apply_standard', true,
      'apply_order', false,
      'expected_exists', false,
      'expected_standard_amount', NULL,
      'expected_order_amount', NULL
    ))
  ));
  IF (v_result->>'inserted_count')::int <> 1 THEN
    RAISE EXCEPTION 'insert count %', v_result;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.smartpass_items
    WHERE parent_part_number = 'ISO-NEW-001' AND standard_amount = 0 AND order_amount IS NULL
  ) THEN
    RAISE EXCEPTION '0 yen insert failed';
  END IF;

  -- 同じ request_id の再送
  v_result := public.apply_smartpass_csv_import(jsonb_build_object(
    'filename', 'isolated-new.csv',
    'source_row_count', 1,
    'unique_count', 1,
    'duplicate_count', 0,
    'request_id', '11111111-1111-4111-8111-111111111111',
    'catalog_stamp', v_stamp,
    'rows', jsonb_build_array()
  ));
  IF COALESCE((v_result->>'replayed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'replay failed %', v_result;
  END IF;
  SELECT COUNT(*) INTO v_imports FROM public.smartpass_imports WHERE source_filename = 'isolated-new.csv';
  IF v_imports <> 1 THEN
    RAISE EXCEPTION 'duplicate history %', v_imports;
  END IF;

  -- 金額更新
  v_stamp := public.smartpass_catalog_stamp();
  v_result := public.apply_smartpass_csv_import(jsonb_build_object(
    'filename', 'isolated-update.csv',
    'source_row_count', 1,
    'unique_count', 1,
    'duplicate_count', 0,
    'request_id', '22222222-2222-4222-8222-222222222222',
    'catalog_stamp', v_stamp,
    'rows', jsonb_build_array(jsonb_build_object(
      'parent_part_number', 'ISO-NEW-001',
      'model_number', 'ISO-M-001',
      'model_name', '隔離追加',
      'standard_amount', 1500,
      'order_amount', 800,
      'apply_standard', true,
      'apply_order', true,
      'expected_exists', true,
      'expected_standard_amount', 0,
      'expected_order_amount', NULL
    ))
  ));
  IF (v_result->>'updated_count')::int <> 1 THEN
    RAISE EXCEPTION 'update count %', v_result;
  END IF;

  -- 再取り込み（同じ金額）は更新対象なし。関数は空行でも履歴を作るので、ここでは呼ばず件数だけ見る
  SELECT COUNT(*) INTO v_catalog FROM public.smartpass_items WHERE parent_part_number = 'ISO-NEW-001';
  IF v_catalog <> 1 THEN
    RAISE EXCEPTION 'reimport duplicated catalog';
  END IF;

  -- 除外を付けてから金額更新しても除外が残る
  SELECT id INTO v_item FROM public.smartpass_items WHERE parent_part_number = 'ISO-NEW-001';
  SELECT id INTO v_product FROM public.products ORDER BY id LIMIT 1;
  INSERT INTO public.smartpass_exclusions (product_id, smartpass_item_id) VALUES (v_product, v_item);
  v_stamp := public.smartpass_catalog_stamp();
  PERFORM public.apply_smartpass_csv_import(jsonb_build_object(
    'filename', 'isolated-exclusion.csv',
    'source_row_count', 1,
    'unique_count', 1,
    'duplicate_count', 0,
    'request_id', '33333333-3332-4333-8333-333333333333',
    'catalog_stamp', v_stamp,
    'rows', jsonb_build_array(jsonb_build_object(
      'parent_part_number', 'ISO-NEW-001',
      'model_number', 'ISO-M-001',
      'model_name', '隔離追加',
      'standard_amount', 1600,
      'order_amount', 800,
      'apply_standard', true,
      'apply_order', false,
      'expected_exists', true,
      'expected_standard_amount', 1500,
      'expected_order_amount', 800
    ))
  ));
  SELECT COUNT(*) INTO v_exclusions FROM public.smartpass_exclusions WHERE smartpass_item_id = v_item;
  IF v_exclusions <> 1 THEN
    RAISE EXCEPTION 'exclusion lost';
  END IF;

  -- 古い確認内容では上書きしない
  BEGIN
    v_stamp := public.smartpass_catalog_stamp();
    PERFORM public.apply_smartpass_csv_import(jsonb_build_object(
      'filename', 'isolated-stale.csv',
      'source_row_count', 1,
      'unique_count', 1,
      'duplicate_count', 0,
      'request_id', '44444444-4444-4444-8444-444444444444',
      'catalog_stamp', v_stamp,
      'rows', jsonb_build_array(jsonb_build_object(
        'parent_part_number', 'ISO-NEW-001',
        'model_number', 'ISO-M-001',
        'model_name', '隔離追加',
        'standard_amount', 1,
        'order_amount', 800,
        'apply_standard', true,
        'apply_order', false,
        'expected_exists', true,
        'expected_standard_amount', 1500,
        'expected_order_amount', 800
      ))
    ));
    RAISE EXCEPTION 'stale update should fail';
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE '%確認後にカタログが変わった%' THEN
      RAISE;
    END IF;
  END;
  IF NOT EXISTS (
    SELECT 1 FROM public.smartpass_items
    WHERE parent_part_number = 'ISO-NEW-001' AND standard_amount = 1600
  ) THEN
    RAISE EXCEPTION 'stale overwrite happened';
  END IF;

  -- 途中失敗でロールバック
  SELECT COUNT(*) INTO v_catalog FROM public.smartpass_items;
  SELECT COUNT(*) INTO v_imports FROM public.smartpass_imports;
  BEGIN
    v_stamp := public.smartpass_catalog_stamp();
    PERFORM public.apply_smartpass_csv_import(jsonb_build_object(
      'filename', 'isolated-rollback.csv',
      'source_row_count', 2,
      'unique_count', 2,
      'duplicate_count', 0,
      'request_id', '55555555-5555-4555-8555-555555555555',
      'catalog_stamp', v_stamp,
      'rows', jsonb_build_array(
        jsonb_build_object(
          'parent_part_number', 'ISO-ROLL-001',
          'model_number', 'ISO-M-ROLL',
          'model_name', '途中失敗',
          'standard_amount', 10,
          'order_amount', 20,
          'apply_standard', true,
          'apply_order', true,
          'expected_exists', false,
          'expected_standard_amount', NULL,
          'expected_order_amount', NULL
        ),
        jsonb_build_object(
          'parent_part_number', '',
          'model_number', 'ISO-M-ROLL',
          'model_name', '途中失敗',
          'standard_amount', 10,
          'order_amount', 20,
          'apply_standard', true,
          'apply_order', true,
          'expected_exists', false,
          'expected_standard_amount', NULL,
          'expected_order_amount', NULL
        )
      )
    ));
    RAISE EXCEPTION 'rollback case should fail';
  EXCEPTION WHEN others THEN
    IF SQLERRM = 'rollback case should fail' THEN
      RAISE;
    END IF;
  END;
  IF (SELECT COUNT(*) FROM public.smartpass_items) <> v_catalog THEN
    RAISE EXCEPTION 'catalog not rolled back';
  END IF;
  IF (SELECT COUNT(*) FROM public.smartpass_imports) <> v_imports THEN
    RAISE EXCEPTION 'history not rolled back';
  END IF;
  IF EXISTS (SELECT 1 FROM public.smartpass_items WHERE parent_part_number = 'ISO-ROLL-001') THEN
    RAISE EXCEPTION 'partial insert remained';
  END IF;

  SELECT md5(string_agg(id::text || '|' || quantity::text || '|' || unit_price::text || '|' || stock_amount::text, E'\n' ORDER BY id))
    INTO v_after_products FROM public.products;
  IF v_after_products IS DISTINCT FROM v_before_products THEN
    RAISE EXCEPTION 'products fingerprint changed';
  END IF;
END $$;
SQL

echo "isolated_ok"
