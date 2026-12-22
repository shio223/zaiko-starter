-- SmartPassの手入力。カタログ行のIDは変えない。
-- 親品番・型式番号を変えても、手動で結んだ在庫商品との組は残す。
-- 自動照合は品番の完全一致のまま。手動の組は別表で区別する。
-- 同じ親品番の標準金額と発注金額は同時に更新する。発注金額は標準金額の75%。
-- 丸めが必要な金額は保存しない。products の品番・品名・数量・単価・在庫金額は変えない。
-- CSV取り込み履歴とは別の表に、手入力の変更を残す。
-- 編集開始時点の更新日時、対象件数、紐付け件数と違う場合は保存しない。
-- 確認と更新は CSV取込と同じ advisory lock の同一トランザクションで行う。
-- 適用は承認後。anon / authenticated には権限を付けない。

BEGIN;

CREATE TABLE IF NOT EXISTS public.smartpass_manual_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products (id) ON DELETE CASCADE,
  smartpass_item_id UUID NOT NULL REFERENCES public.smartpass_items (id) ON DELETE RESTRICT,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT smartpass_manual_links_pair_unique UNIQUE (product_id, smartpass_item_id)
);

COMMENT ON TABLE public.smartpass_manual_links IS
  '手入力で結んだ在庫商品とSmartPass明細。自動照合とは別に残す。';

CREATE INDEX IF NOT EXISTS idx_smartpass_manual_links_product
  ON public.smartpass_manual_links (product_id);
CREATE INDEX IF NOT EXISTS idx_smartpass_manual_links_item
  ON public.smartpass_manual_links (smartpass_item_id);

CREATE TABLE IF NOT EXISTS public.smartpass_manual_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  action TEXT NOT NULL,
  product_id UUID REFERENCES public.products (id) ON DELETE SET NULL,
  smartpass_item_id UUID NOT NULL REFERENCES public.smartpass_items (id) ON DELETE RESTRICT,
  before_parent_part_number TEXT,
  before_model_number TEXT,
  before_model_name TEXT,
  before_standard_amount NUMERIC(14, 2),
  before_order_amount NUMERIC(14, 2),
  after_parent_part_number TEXT NOT NULL,
  after_model_number TEXT NOT NULL,
  after_model_name TEXT NOT NULL,
  after_standard_amount NUMERIC(14, 2),
  after_order_amount NUMERIC(14, 2),
  amount_item_count INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT smartpass_manual_changes_action CHECK (
    action IN ('create', 'link', 'update')
  ),
  CONSTRAINT smartpass_manual_changes_amount_count CHECK (amount_item_count >= 0)
);

COMMENT ON TABLE public.smartpass_manual_changes IS
  'SmartPassの手入力履歴。CSV取り込み履歴の smartpass_imports とは分ける。';

ALTER TABLE public.smartpass_manual_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smartpass_manual_changes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.smartpass_manual_links FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.smartpass_manual_changes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.smartpass_manual_links TO service_role;
GRANT ALL ON TABLE public.smartpass_manual_changes TO service_role;

CREATE OR REPLACE FUNCTION public.smartpass_strip_hyphens(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT regexp_replace(
    COALESCE(p_value, ''),
    '[-‐‑‒–—−﹣－]',
    '',
    'g'
  );
$$;

CREATE OR REPLACE FUNCTION public.smartpass_linked_product_count(p_item_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COUNT(*)::integer
  FROM public.products AS product
  JOIN public.smartpass_items AS item ON item.id = p_item_id
  WHERE product.supplier IN ('0802', '802', '０８０２')
    AND NOT EXISTS (
      SELECT 1
      FROM public.smartpass_exclusions AS exclusion
      WHERE exclusion.product_id = product.id
        AND exclusion.smartpass_item_id = item.id
    )
    AND (
      EXISTS (
        SELECT 1
        FROM public.smartpass_manual_links AS link
        WHERE link.product_id = product.id
          AND link.smartpass_item_id = item.id
      )
      OR product.part_number = item.parent_part_number
      OR product.part_number = item.model_number
      OR (
        product.part_number <> ''
        AND public.smartpass_strip_hyphens(product.part_number) <> ''
        AND product.part_number IS DISTINCT FROM item.parent_part_number
        AND product.part_number IS DISTINCT FROM item.model_number
        AND (
          public.smartpass_strip_hyphens(product.part_number)
            = public.smartpass_strip_hyphens(item.parent_part_number)
          OR public.smartpass_strip_hyphens(product.part_number)
            = public.smartpass_strip_hyphens(item.model_number)
        )
      )
    );
$$;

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
  IF v_parent = '' OR v_model = '' OR v_name = ''
     OR v_parent <> btrim(v_parent)
     OR v_model <> btrim(v_model)
     OR v_name <> btrim(v_name)
     OR char_length(v_parent) > 500
     OR char_length(v_model) > 500
     OR char_length(v_name) > 500 THEN
    RAISE EXCEPTION '親品番、型式番号、型式名称が不正です';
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
          AND parent_part_number = v_existing.parent_part_number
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
    UPDATE public.smartpass_items
    SET standard_amount = v_standard,
        order_amount = v_order
    WHERE parent_part_number = v_existing.parent_part_number
      AND (
        standard_amount IS DISTINCT FROM v_standard
        OR order_amount IS DISTINCT FROM v_order
      );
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
  'SmartPassの手入力を1トランザクションで保存する。在庫の品番・数量・金額は変えない。';

REVOKE ALL ON FUNCTION public.smartpass_strip_hyphens(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.smartpass_linked_product_count(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_smartpass_manual_edit(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.smartpass_strip_hyphens(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.smartpass_linked_product_count(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_smartpass_manual_edit(jsonb) TO service_role;

COMMIT;
