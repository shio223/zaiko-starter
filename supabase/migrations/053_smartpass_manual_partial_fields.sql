-- SmartPass手入力で、親品番・型式番号・型式名称のいずれかがあれば保存できるようにする。
-- CSV取込の3項目必須は変えない。空の親品番では、同じ親品番への金額展開をしない。
-- 051の再適用はしない。

BEGIN;

ALTER TABLE public.smartpass_items
  DROP CONSTRAINT IF EXISTS smartpass_items_fields_present;

ALTER TABLE public.smartpass_items
  ADD CONSTRAINT smartpass_items_fields_present CHECK (
    (
      parent_part_number <> ''
      OR model_number <> ''
      OR model_name <> ''
    )
    AND parent_part_number = btrim(parent_part_number)
    AND model_number = btrim(model_number)
    AND model_name = btrim(model_name)
  );

CREATE OR REPLACE FUNCTION public.apply_smartpass_manual_edit(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product_id uuid;
  v_item_id uuid;
  v_requested_item_id uuid;
  v_parent text;
  v_model text;
  v_name text;
  v_standard_text text;
  v_standard numeric(14, 2);
  v_order numeric(14, 2);
  v_apply_amount boolean := false;
  v_existing public.smartpass_items%ROWTYPE;
  v_before public.smartpass_items%ROWTYPE;
  v_duplicate_id uuid;
  v_amount_count integer := 0;
  v_action text;
  v_before_count bigint;
  v_before_quantity numeric;
  v_before_unit_price numeric;
  v_before_stock_amount numeric;
  v_after_count bigint;
  v_after_quantity numeric;
  v_after_unit_price numeric;
  v_after_stock_amount numeric;
  v_expected_updated_at timestamptz;
  v_expected_existing_id uuid;
  v_expected_amount_count integer;
  v_expected_linked_count integer;
  v_expected_manual_count integer;
  v_current_amount_count integer;
  v_current_linked_count integer;
  v_current_manual_count integer;
  v_sibling jsonb;
  v_sibling_id uuid;
  v_sibling_updated_at timestamptz;
  v_conflict text := '他の端末またはCSV取込によってデータが更新されました。最新情報を確認してください。';
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION '手入力の内容が不正です';
  END IF;

  BEGIN
    v_product_id := (p_payload->>'product_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION '在庫商品が不正です';
  END;
  IF v_product_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.products WHERE id = v_product_id
  ) THEN
    RAISE EXCEPTION '在庫商品がありません';
  END IF;

  IF COALESCE(p_payload->>'item_id', '') <> '' THEN
    BEGIN
      v_item_id := (p_payload->>'item_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'SmartPass明細が不正です';
    END;
  END IF;
  v_requested_item_id := v_item_id;

  v_parent := COALESCE(p_payload->>'parent_part_number', '');
  v_model := COALESCE(p_payload->>'model_number', '');
  v_name := COALESCE(p_payload->>'model_name', '');
  IF (v_parent = '' AND v_model = '' AND v_name = '')
     OR v_parent <> btrim(v_parent)
     OR v_model <> btrim(v_model)
     OR v_name <> btrim(v_name)
     OR char_length(v_parent) > 500
     OR char_length(v_model) > 500
     OR char_length(v_name) > 500 THEN
    RAISE EXCEPTION '親品番、型式番号、型式名称のいずれかを入力してください';
  END IF;

  v_standard_text := btrim(COALESCE(p_payload->>'standard_amount', ''));
  IF v_standard_text <> '' THEN
    IF v_standard_text !~ '^[0-9]+(\.[0-9]{1,2})?$' THEN
      RAISE EXCEPTION '標準金額が不正です';
    END IF;
    v_standard := v_standard_text::numeric;
    IF v_standard < 0 OR v_standard > 999999999999.99 THEN
      RAISE EXCEPTION '標準金額が不正です';
    END IF;
    IF (v_standard * 0.75) <> round(v_standard * 0.75, 2) THEN
      RAISE EXCEPTION '発注金額を標準金額の75%%として小数第2位まで正確に計算できません';
    END IF;
    v_order := v_standard * 0.75;
    v_apply_amount := true;
  END IF;

  IF jsonb_typeof(p_payload->'expected_siblings') <> 'array' THEN
    RAISE EXCEPTION '手入力の確認情報が不正です';
  END IF;
  BEGIN
    v_expected_amount_count := (p_payload->>'expected_amount_item_count')::integer;
    v_expected_linked_count := (p_payload->>'expected_linked_count')::integer;
    v_expected_manual_count := (p_payload->>'expected_manual_link_count')::integer;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION '手入力の確認情報が不正です';
  END;
  IF v_expected_amount_count IS NULL OR v_expected_amount_count < 0
     OR v_expected_linked_count IS NULL OR v_expected_linked_count < 0
     OR v_expected_manual_count IS NULL OR v_expected_manual_count < 0 THEN
    RAISE EXCEPTION '手入力の確認情報が不正です';
  END IF;
  IF v_item_id IS NOT NULL THEN
    BEGIN
      v_expected_updated_at := (p_payload->>'expected_updated_at')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION '手入力の確認情報が不正です';
    END;
    IF v_expected_updated_at IS NULL THEN
      RAISE EXCEPTION '手入力の確認情報が不正です';
    END IF;
  ELSIF COALESCE(p_payload->>'expected_existing_item_id', '') <> '' THEN
    BEGIN
      v_expected_existing_id := (p_payload->>'expected_existing_item_id')::uuid;
      v_expected_updated_at := (p_payload->>'expected_updated_at')::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION '手入力の確認情報が不正です';
    END;
    IF v_expected_existing_id IS NULL OR v_expected_updated_at IS NULL THEN
      RAISE EXCEPTION '手入力の確認情報が不正です';
    END IF;
  ELSIF COALESCE(p_payload->>'expected_updated_at', '') <> '' THEN
    RAISE EXCEPTION '手入力の確認情報が不正です';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('apply_smartpass_csv_import'));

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

  IF v_item_id IS NULL THEN
    SELECT * INTO v_existing
    FROM public.smartpass_items
    WHERE parent_part_number = v_parent
      AND model_number = v_model
      AND model_name = v_name
    FOR UPDATE;
    IF FOUND THEN
      IF v_expected_existing_id IS NULL
         OR v_existing.id IS DISTINCT FROM v_expected_existing_id
         OR v_existing.updated_at IS DISTINCT FROM v_expected_updated_at THEN
        RAISE EXCEPTION '%', v_conflict;
      END IF;
      v_item_id := v_existing.id;
    ELSIF v_expected_existing_id IS NOT NULL THEN
      RAISE EXCEPTION '%', v_conflict;
    END IF;
  END IF;

  IF v_item_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.smartpass_items
    WHERE id = v_item_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'SmartPass明細がありません';
    END IF;
    IF v_existing.updated_at IS DISTINCT FROM v_expected_updated_at
       OR v_existing.parent_part_number IS DISTINCT FROM COALESCE(p_payload->>'expected_parent_part_number', '')
       OR v_existing.model_number IS DISTINCT FROM COALESCE(p_payload->>'expected_model_number', '')
       OR v_existing.model_name IS DISTINCT FROM COALESCE(p_payload->>'expected_model_name', '')
       OR v_existing.standard_amount IS DISTINCT FROM NULLIF(p_payload->>'expected_standard_amount', '')::numeric
       OR v_existing.order_amount IS DISTINCT FROM NULLIF(p_payload->>'expected_order_amount', '')::numeric THEN
      RAISE EXCEPTION '%', v_conflict;
    END IF;

    IF v_existing.parent_part_number = '' THEN
      v_current_amount_count := 1;
      IF v_expected_amount_count IS DISTINCT FROM 1
         OR jsonb_array_length(p_payload->'expected_siblings') <> 1 THEN
        RAISE EXCEPTION '%', v_conflict;
      END IF;
    ELSE
      PERFORM 1
      FROM public.smartpass_items
      WHERE parent_part_number = v_existing.parent_part_number
      FOR UPDATE;

      SELECT COUNT(*)::integer INTO v_current_amount_count
      FROM public.smartpass_items
      WHERE parent_part_number = v_existing.parent_part_number;
      IF v_current_amount_count IS DISTINCT FROM v_expected_amount_count
         OR jsonb_array_length(p_payload->'expected_siblings') <> v_expected_amount_count THEN
        RAISE EXCEPTION '%', v_conflict;
      END IF;
    END IF;

    FOR v_sibling IN
      SELECT value FROM jsonb_array_elements(p_payload->'expected_siblings')
    LOOP
      BEGIN
        v_sibling_id := (v_sibling->>'id')::uuid;
        v_sibling_updated_at := (v_sibling->>'updated_at')::timestamptz;
      EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
        RAISE EXCEPTION '手入力の確認情報が不正です';
      END;
      IF NOT EXISTS (
        SELECT 1
        FROM public.smartpass_items
        WHERE id = v_sibling_id
          AND (
            (v_existing.parent_part_number = '' AND id = v_item_id)
            OR parent_part_number = v_existing.parent_part_number
          )
          AND updated_at IS NOT DISTINCT FROM v_sibling_updated_at
          AND standard_amount IS NOT DISTINCT FROM NULLIF(v_sibling->>'standard_amount', '')::numeric
          AND order_amount IS NOT DISTINCT FROM NULLIF(v_sibling->>'order_amount', '')::numeric
      ) THEN
        RAISE EXCEPTION '%', v_conflict;
      END IF;
    END LOOP;

    SELECT COUNT(*)::integer INTO v_current_manual_count
    FROM public.smartpass_manual_links
    WHERE smartpass_item_id = v_item_id;
    v_current_linked_count := public.smartpass_linked_product_count(v_item_id);
    IF v_current_manual_count IS DISTINCT FROM v_expected_manual_count
       OR v_current_linked_count IS DISTINCT FROM v_expected_linked_count THEN
      RAISE EXCEPTION '%', v_conflict;
    END IF;
  END IF;

  SELECT id INTO v_duplicate_id
  FROM public.smartpass_items
  WHERE parent_part_number = v_parent
    AND model_number = v_model
    AND model_name = v_name
    AND (v_item_id IS NULL OR id <> v_item_id);

  IF v_requested_item_id IS NULL THEN
    IF v_item_id IS NOT NULL THEN
      v_action := 'link';
      SELECT * INTO v_existing FROM public.smartpass_items WHERE id = v_item_id;
    ELSE
      INSERT INTO public.smartpass_items (
        parent_part_number,
        model_number,
        model_name,
        standard_amount,
        order_amount
      ) VALUES (
        v_parent,
        v_model,
        v_name,
        CASE WHEN v_apply_amount THEN v_standard ELSE NULL END,
        CASE WHEN v_apply_amount THEN v_order ELSE NULL END
      )
      RETURNING * INTO v_existing;
      v_item_id := v_existing.id;
      v_action := 'create';
    END IF;
  ELSE
    SELECT * INTO v_existing FROM public.smartpass_items WHERE id = v_item_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'SmartPass明細がありません';
    END IF;
    IF v_duplicate_id IS NOT NULL THEN
      RAISE EXCEPTION '同じ親品番、型式番号、型式名称が既にあります';
    END IF;
    v_action := 'update';
  END IF;
  v_before := v_existing;

  IF v_apply_amount AND v_action <> 'create' THEN
    IF v_existing.parent_part_number = '' THEN
      UPDATE public.smartpass_items
      SET standard_amount = v_standard,
          order_amount = v_order
      WHERE id = v_item_id
        AND (
          standard_amount IS DISTINCT FROM v_standard
          OR order_amount IS DISTINCT FROM v_order
        );
    ELSE
      UPDATE public.smartpass_items
      SET standard_amount = v_standard,
          order_amount = v_order
      WHERE parent_part_number = v_existing.parent_part_number
        AND (
          standard_amount IS DISTINCT FROM v_standard
          OR order_amount IS DISTINCT FROM v_order
        );
    END IF;
    GET DIAGNOSTICS v_amount_count = ROW_COUNT;
  ELSIF v_apply_amount AND v_action = 'create' THEN
    v_amount_count := 1;
  END IF;

  IF v_action = 'update' THEN
    UPDATE public.smartpass_items
    SET parent_part_number = v_parent,
        model_number = v_model,
        model_name = v_name
    WHERE id = v_item_id;
  END IF;

  INSERT INTO public.smartpass_manual_links (product_id, smartpass_item_id)
  VALUES (v_product_id, v_item_id)
  ON CONFLICT (product_id, smartpass_item_id) DO NOTHING;

  SELECT * INTO v_existing FROM public.smartpass_items WHERE id = v_item_id;

  INSERT INTO public.smartpass_manual_changes (
    action,
    product_id,
    smartpass_item_id,
    before_parent_part_number,
    before_model_number,
    before_model_name,
    before_standard_amount,
    before_order_amount,
    after_parent_part_number,
    after_model_number,
    after_model_name,
    after_standard_amount,
    after_order_amount,
    amount_item_count
  ) VALUES (
    v_action,
    v_product_id,
    v_item_id,
    CASE WHEN v_action = 'create' THEN NULL ELSE v_before.parent_part_number END,
    CASE WHEN v_action = 'create' THEN NULL ELSE v_before.model_number END,
    CASE WHEN v_action = 'create' THEN NULL ELSE v_before.model_name END,
    CASE WHEN v_action = 'create' THEN NULL ELSE v_before.standard_amount END,
    CASE WHEN v_action = 'create' THEN NULL ELSE v_before.order_amount END,
    v_existing.parent_part_number,
    v_existing.model_number,
    v_existing.model_name,
    v_existing.standard_amount,
    v_existing.order_amount,
    v_amount_count
  );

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
    RAISE EXCEPTION '在庫の件数・数量・単価・在庫金額が変化したため手入力を取り消します';
  END IF;

  RETURN jsonb_build_object(
    'item_id', v_item_id,
    'action', v_action,
    'amount_item_count', v_amount_count
  );
END;
$$;

COMMENT ON FUNCTION public.apply_smartpass_manual_edit(jsonb) IS
  'SmartPassの手入力を1トランザクションで保存する。親品番・型式番号・型式名称のいずれかがあれば保存する。在庫の品番・数量・金額は変えない。';

REVOKE ALL ON FUNCTION public.apply_smartpass_manual_edit(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_smartpass_manual_edit(jsonb) TO service_role;

COMMIT;
