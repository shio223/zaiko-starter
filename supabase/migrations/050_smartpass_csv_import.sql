-- SmartPass CSVの画面取り込み。
-- 既存の3項目は消さない。同じ組み合わせは追加せず、有効な金額だけを更新する。
-- 除外は smartpass_item_id を残すことで維持する。
-- products の品番・品名・数量・単価・在庫金額は変えない。
-- 確認後にカタログが変わっていたら上書きせず取り消す。
-- 同じ request_id の再実行は、最初の結果を返すだけで二重登録しない。
-- 途中で失敗した場合は関数全体がロールバックされる。
-- このファイルは表と関数だけを作る。カタログの行は投入しない。
-- 適用は承認後。anon / authenticated には実行権限を付けない。

BEGIN;

ALTER TABLE public.smartpass_imports
  ADD COLUMN IF NOT EXISTS updated_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.smartpass_imports
  ADD COLUMN IF NOT EXISTS request_id UUID;

ALTER TABLE public.smartpass_imports
  DROP CONSTRAINT IF EXISTS smartpass_imports_updated_count_nonnegative;

ALTER TABLE public.smartpass_imports
  ADD CONSTRAINT smartpass_imports_updated_count_nonnegative
  CHECK (updated_count >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS idx_smartpass_imports_request_id
  ON public.smartpass_imports (request_id)
  WHERE request_id IS NOT NULL;

COMMENT ON COLUMN public.smartpass_imports.updated_count IS
  '既存カタログの標準金額または発注金額を更新した件数。';
COMMENT ON COLUMN public.smartpass_imports.request_id IS
  '同じ確認からの再送を1回だけ登録するための識別子。';

CREATE OR REPLACE FUNCTION public.smartpass_catalog_stamp()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT md5(COALESCE(string_agg(
    parent_part_number || '|' ||
    model_number || '|' ||
    model_name || '|' ||
    COALESCE(to_char(standard_amount, 'FM999999999990.00'), '') || '|' ||
    COALESCE(to_char(order_amount, 'FM999999999990.00'), ''),
    E'\n'
    ORDER BY (
      parent_part_number || '|' ||
      model_number || '|' ||
      model_name || '|' ||
      COALESCE(to_char(standard_amount, 'FM999999999990.00'), '') || '|' ||
      COALESCE(to_char(order_amount, 'FM999999999990.00'), '')
    ) COLLATE "C"
  ), ''))
  FROM public.smartpass_items;
$$;

CREATE OR REPLACE FUNCTION public.apply_smartpass_csv_import(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_filename text;
  v_source_row_count integer;
  v_unique_count integer;
  v_duplicate_count integer;
  v_request_id uuid;
  v_expected_stamp text;
  v_current_stamp text;
  v_import_id uuid;
  v_inserted integer := 0;
  v_updated integer := 0;
  v_skipped integer := 0;
  v_before_count bigint;
  v_before_quantity numeric;
  v_before_unit_price numeric;
  v_before_stock_amount numeric;
  v_after_count bigint;
  v_after_quantity numeric;
  v_after_unit_price numeric;
  v_after_stock_amount numeric;
  v_existing record;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION '取り込み内容が不正です';
  END IF;

  v_filename := btrim(COALESCE(p_payload->>'filename', ''));
  IF v_filename = '' OR char_length(v_filename) > 200
     OR position(E'\r' IN v_filename) > 0
     OR position(E'\n' IN v_filename) > 0 THEN
    RAISE EXCEPTION '取り込みファイル名が不正です';
  END IF;

  v_source_row_count := COALESCE((p_payload->>'source_row_count')::integer, -1);
  v_unique_count := COALESCE((p_payload->>'unique_count')::integer, -1);
  v_duplicate_count := COALESCE((p_payload->>'duplicate_count')::integer, -1);
  IF v_source_row_count < 0 OR v_unique_count < 0 OR v_duplicate_count < 0 THEN
    RAISE EXCEPTION '取り込み件数が不正です';
  END IF;
  IF jsonb_typeof(p_payload->'rows') <> 'array' THEN
    RAISE EXCEPTION '取り込み行がありません';
  END IF;

  BEGIN
    v_request_id := (p_payload->>'request_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION '取り込み識別子が不正です';
  END;
  IF v_request_id IS NULL THEN
    RAISE EXCEPTION '取り込み識別子が不正です';
  END IF;

  v_expected_stamp := COALESCE(p_payload->>'catalog_stamp', '');
  IF v_expected_stamp !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION '確認時点のカタログ情報が不正です';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('apply_smartpass_csv_import'));

  SELECT id, inserted_count, updated_count, skipped_duplicate_count
    INTO v_import_id, v_inserted, v_updated, v_skipped
  FROM public.smartpass_imports
  WHERE request_id = v_request_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'import_id', v_import_id,
      'inserted_count', v_inserted,
      'updated_count', v_updated,
      'skipped_duplicate_count', v_skipped,
      'replayed', true
    );
  END IF;

  LOCK TABLE public.smartpass_items IN SHARE ROW EXCLUSIVE MODE;

  v_current_stamp := public.smartpass_catalog_stamp();
  IF v_current_stamp IS DISTINCT FROM v_expected_stamp THEN
    RAISE EXCEPTION '確認後にカタログが変わったため取り込みを取り消します';
  END IF;

  SELECT
    COUNT(*)::bigint,
    COALESCE(SUM(quantity), 0),
    COALESCE(SUM(unit_price), 0),
    COALESCE(SUM(stock_amount), 0)
  INTO
    v_before_count,
    v_before_quantity,
    v_before_unit_price,
    v_before_stock_amount
  FROM public.products;

  DROP TABLE IF EXISTS smartpass_csv_stage;
  CREATE TEMP TABLE smartpass_csv_stage (
    parent_part_number text NOT NULL,
    model_number text NOT NULL,
    model_name text NOT NULL,
    standard_amount numeric(14, 2),
    order_amount numeric(14, 2),
    apply_standard boolean NOT NULL,
    apply_order boolean NOT NULL,
    expected_exists boolean NOT NULL,
    expected_standard_amount numeric(14, 2),
    expected_order_amount numeric(14, 2)
  ) ON COMMIT DROP;

  INSERT INTO smartpass_csv_stage (
    parent_part_number,
    model_number,
    model_name,
    standard_amount,
    order_amount,
    apply_standard,
    apply_order,
    expected_exists,
    expected_standard_amount,
    expected_order_amount
  )
  SELECT
    x.parent_part_number,
    x.model_number,
    x.model_name,
    x.standard_amount,
    x.order_amount,
    COALESCE(x.apply_standard, false),
    COALESCE(x.apply_order, false),
    COALESCE(x.expected_exists, false),
    x.expected_standard_amount,
    x.expected_order_amount
  FROM jsonb_to_recordset(p_payload->'rows') AS x(
    parent_part_number text,
    model_number text,
    model_name text,
    standard_amount numeric,
    order_amount numeric,
    apply_standard boolean,
    apply_order boolean,
    expected_exists boolean,
    expected_standard_amount numeric,
    expected_order_amount numeric
  );

  IF EXISTS (
    SELECT 1
    FROM smartpass_csv_stage
    WHERE parent_part_number IS NULL
       OR model_number IS NULL
       OR model_name IS NULL
       OR parent_part_number = ''
       OR model_number = ''
       OR model_name = ''
       OR parent_part_number <> btrim(parent_part_number)
       OR model_number <> btrim(model_number)
       OR model_name <> btrim(model_name)
  ) THEN
    RAISE EXCEPTION '空、または前後に空白がある行があるため取り込みを取り消します';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM smartpass_csv_stage
    WHERE (apply_standard AND (standard_amount IS NULL OR standard_amount < 0))
       OR (apply_order AND (order_amount IS NULL OR order_amount < 0))
       OR (standard_amount IS NOT NULL AND standard_amount > 999999999999.99)
       OR (order_amount IS NOT NULL AND order_amount > 999999999999.99)
  ) THEN
    RAISE EXCEPTION '不正な金額があるため取り込みを取り消します';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM smartpass_csv_stage
    GROUP BY parent_part_number, model_number, model_name
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION '同じ3項目が重複しているため取り込みを取り消します';
  END IF;

  FOR v_existing IN
    SELECT
      stage.parent_part_number,
      stage.model_number,
      stage.model_name,
      stage.expected_exists,
      stage.expected_standard_amount,
      stage.expected_order_amount,
      item.id,
      item.standard_amount,
      item.order_amount
    FROM smartpass_csv_stage AS stage
    LEFT JOIN public.smartpass_items AS item
      ON item.parent_part_number = stage.parent_part_number
     AND item.model_number = stage.model_number
     AND item.model_name = stage.model_name
  LOOP
    IF v_existing.expected_exists THEN
      IF v_existing.id IS NULL
         OR v_existing.standard_amount IS DISTINCT FROM v_existing.expected_standard_amount
         OR v_existing.order_amount IS DISTINCT FROM v_existing.expected_order_amount THEN
        RAISE EXCEPTION '確認後にカタログが変わったため取り込みを取り消します';
      END IF;
    ELSIF v_existing.id IS NOT NULL THEN
      RAISE EXCEPTION '確認後にカタログが変わったため取り込みを取り消します';
    END IF;
  END LOOP;

  INSERT INTO public.smartpass_imports (
    source_filename,
    source_row_count,
    unique_count,
    inserted_count,
    skipped_duplicate_count,
    updated_count,
    request_id
  ) VALUES (
    v_filename,
    v_source_row_count,
    v_unique_count,
    0,
    0,
    0,
    v_request_id
  )
  RETURNING id INTO v_import_id;

  WITH inserted AS (
    INSERT INTO public.smartpass_items (
      parent_part_number,
      model_number,
      model_name,
      standard_amount,
      order_amount,
      import_id
    )
    SELECT
      stage.parent_part_number,
      stage.model_number,
      stage.model_name,
      CASE WHEN stage.apply_standard THEN stage.standard_amount ELSE NULL END,
      CASE WHEN stage.apply_order THEN stage.order_amount ELSE NULL END,
      v_import_id
    FROM smartpass_csv_stage AS stage
    WHERE stage.expected_exists = false
    ON CONFLICT (parent_part_number, model_number, model_name) DO NOTHING
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_inserted FROM inserted;

  IF v_inserted <> (
    SELECT COUNT(*) FROM smartpass_csv_stage WHERE expected_exists = false
  ) THEN
    RAISE EXCEPTION '確認後にカタログが変わったため取り込みを取り消します';
  END IF;

  WITH updated AS (
    UPDATE public.smartpass_items AS item
    SET
      standard_amount = CASE
        WHEN stage.apply_standard THEN stage.standard_amount
        ELSE item.standard_amount
      END,
      order_amount = CASE
        WHEN stage.apply_order THEN stage.order_amount
        ELSE item.order_amount
      END
    FROM smartpass_csv_stage AS stage
    WHERE stage.expected_exists = true
      AND item.parent_part_number = stage.parent_part_number
      AND item.model_number = stage.model_number
      AND item.model_name = stage.model_name
      AND item.standard_amount IS NOT DISTINCT FROM stage.expected_standard_amount
      AND item.order_amount IS NOT DISTINCT FROM stage.expected_order_amount
      AND (
        (stage.apply_standard AND item.standard_amount IS DISTINCT FROM stage.standard_amount)
        OR (stage.apply_order AND item.order_amount IS DISTINCT FROM stage.order_amount)
      )
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_updated FROM updated;

  IF v_updated <> (
    SELECT COUNT(*) FROM smartpass_csv_stage WHERE expected_exists = true
  ) THEN
    RAISE EXCEPTION '確認後にカタログが変わったため取り込みを取り消します';
  END IF;

  UPDATE public.smartpass_imports
  SET
    inserted_count = v_inserted,
    skipped_duplicate_count = GREATEST(v_unique_count - v_inserted, 0),
    updated_count = v_updated
  WHERE id = v_import_id;

  SELECT
    COUNT(*)::bigint,
    COALESCE(SUM(quantity), 0),
    COALESCE(SUM(unit_price), 0),
    COALESCE(SUM(stock_amount), 0)
  INTO
    v_after_count,
    v_after_quantity,
    v_after_unit_price,
    v_after_stock_amount
  FROM public.products;

  IF v_after_count IS DISTINCT FROM v_before_count
     OR v_after_quantity IS DISTINCT FROM v_before_quantity
     OR v_after_unit_price IS DISTINCT FROM v_before_unit_price
     OR v_after_stock_amount IS DISTINCT FROM v_before_stock_amount THEN
    RAISE EXCEPTION '在庫の件数・数量・単価・在庫金額が変化したため取り込みを取り消します';
  END IF;

  RETURN jsonb_build_object(
    'import_id', v_import_id,
    'inserted_count', v_inserted,
    'updated_count', v_updated,
    'skipped_duplicate_count', GREATEST(v_unique_count - v_inserted, 0),
    'replayed', false
  );
END;
$$;

COMMENT ON FUNCTION public.apply_smartpass_csv_import(jsonb) IS
  'SmartPass CSVの追加と金額更新を1トランザクションで行う。在庫の品番・数量・金額は変えない。';
COMMENT ON FUNCTION public.smartpass_catalog_stamp() IS
  '確認時点のカタログ金額を照合するための指紋。';

REVOKE ALL ON FUNCTION public.apply_smartpass_csv_import(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.smartpass_catalog_stamp() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_smartpass_csv_import(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.smartpass_catalog_stamp() TO service_role;

COMMIT;
