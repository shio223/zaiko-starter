-- 担当者マスタと、BT-600取込の行単位の再処理。
-- 製品・在庫数・単価・予定・端末登録は更新しない。
-- 020 / 028 / 044 は再適用しない。既存テーブルの GRANT と RLS は変えない。
-- 入出庫履歴の担当者コードは、このマスタと結びつけない。

BEGIN;

CREATE TABLE IF NOT EXISTS public.inventory_staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_code TEXT NOT NULL,
  staff_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT inventory_staff_code_trimmed CHECK (
    staff_code = btrim(staff_code) AND staff_code <> ''
  ),
  CONSTRAINT inventory_staff_name_present CHECK (btrim(staff_name) <> '')
);

COMMENT ON TABLE public.inventory_staff IS
  '在庫の担当者マスタ。スケジュールの社員マスタとは別。コードは文字のまま保持し、先頭の0を消さない。';
COMMENT ON COLUMN public.inventory_staff.staff_code IS
  '担当者コード。01 と 1 は別。入出庫履歴の staff_code は過去分を書き換えない。';

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_staff_code_unique
  ON public.inventory_staff (staff_code);

DROP TRIGGER IF EXISTS inventory_staff_set_updated_at ON public.inventory_staff;
CREATE TRIGGER inventory_staff_set_updated_at
  BEFORE UPDATE ON public.inventory_staff
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

ALTER TABLE public.inventory_staff ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.inventory_staff FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.inventory_staff TO service_role;

ALTER TABLE public.handheld_import_log_lines
  ADD COLUMN IF NOT EXISTS line_key TEXT;

COMMENT ON COLUMN public.handheld_import_log_lines.line_key IS
  '同一ファイル内の行識別子。成功済みの行を再登録しないために使う。';

CREATE UNIQUE INDEX IF NOT EXISTS idx_handheld_import_log_lines_line_key
  ON public.handheld_import_log_lines (import_log_id, line_key)
  WHERE line_key IS NOT NULL AND line_key <> '';

-- 1行を1トランザクションで反映する。成功済みの行は在庫を動かさない。
-- 失敗した行だけ、同じ識別子で再実行できる。
CREATE OR REPLACE FUNCTION public.apply_handheld_stock_line(
  p_file_hash TEXT,
  p_file_name TEXT,
  p_log_kind TEXT,
  p_device_id TEXT,
  p_row_count INTEGER,
  p_line_key TEXT,
  p_line_number INTEGER,
  p_scanned_at TIMESTAMPTZ,
  p_line_device_id TEXT,
  p_mode SMALLINT,
  p_staff_code TEXT,
  p_shelf_code TEXT,
  p_part_number TEXT,
  p_quantity NUMERIC,
  p_comment TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_log_id UUID;
  v_line_id UUID;
  v_existing_result TEXT;
  v_existing_tx UUID;
  v_existing_unreg UUID;
  v_result TEXT;
  v_message TEXT;
  v_tx_id UUID;
  v_unreg_id UUID;
  v_product_id UUID;
  v_staff TEXT;
  v_part TEXT;
  v_shelf TEXT;
  v_tx public.inventory_transactions%ROWTYPE;
BEGIN
  IF p_file_hash IS NULL OR btrim(p_file_hash) = '' THEN
    RAISE EXCEPTION '取り込み識別子がありません。' USING ERRCODE = '22023';
  END IF;
  IF p_line_key IS NULL OR btrim(p_line_key) = '' THEN
    RAISE EXCEPTION '行の識別子がありません。' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_file_hash, 0));

  INSERT INTO public.handheld_import_logs (
    file_name,
    file_content_hash,
    log_kind,
    device_id,
    row_count,
    status
  ) VALUES (
    COALESCE(p_file_name, ''),
    p_file_hash,
    CASE
      WHEN p_log_kind IN ('inout', 'inventory', 'mixed', 'manual') THEN p_log_kind
      ELSE 'inout'
    END,
    COALESCE(p_device_id, ''),
    GREATEST(COALESCE(p_row_count, 0), 0),
    'partial'
  )
  ON CONFLICT (file_content_hash) DO NOTHING;

  SELECT id INTO v_log_id
  FROM public.handheld_import_logs
  WHERE file_content_hash = p_file_hash
  FOR UPDATE;

  SELECT id, result, inventory_transaction_id, unregistered_entry_id
  INTO v_line_id, v_existing_result, v_existing_tx, v_existing_unreg
  FROM public.handheld_import_log_lines
  WHERE import_log_id = v_log_id
    AND line_key = p_line_key
  FOR UPDATE;

  IF v_line_id IS NOT NULL AND v_existing_result IS DISTINCT FROM 'failed' THEN
    RETURN jsonb_build_object(
      'status', 'already',
      'result', v_existing_result,
      'message', '',
      'importLogId', v_log_id,
      'transactionId', v_existing_tx
    );
  END IF;

  v_staff := NULLIF(btrim(COALESCE(p_staff_code, '')), '');
  v_part := btrim(COALESCE(p_part_number, ''));
  v_shelf := btrim(COALESCE(p_shelf_code, ''));

  IF p_mode = 3 THEN
    v_result := 'skipped_mode3';
    v_message := '棚卸データは現在このシステムでは取込対象外です';
  ELSIF p_mode IS DISTINCT FROM 1 AND p_mode IS DISTINCT FROM 2 THEN
    v_result := 'skipped_other';
    v_message := 'モードが不正です。';
  ELSIF v_part = '' THEN
    v_result := 'failed';
    v_message := '品番が空です。';
  ELSIF p_quantity IS NULL OR p_quantity <= 0 THEN
    v_result := 'failed';
    v_message := '数量が不正です。';
  ELSE
    SELECT id INTO v_product_id
    FROM public.products
    WHERE part_number = v_part
    LIMIT 1;

    IF v_product_id IS NULL THEN
      v_result := 'skipped_unregistered';
      v_message := '未登録';
      v_unreg_id := v_existing_unreg;
      IF v_unreg_id IS NULL THEN
        INSERT INTO public.unregistered_entries (
          import_log_id,
          scanned_at,
          device_id,
          mode,
          staff_code,
          shelf_code,
          part_number,
          quantity,
          status,
          note
        ) VALUES (
          v_log_id,
          p_scanned_at,
          COALESCE(p_line_device_id, ''),
          p_mode,
          v_staff,
          v_shelf,
          v_part,
          p_quantity,
          'open',
          'KEYENCE取込: マスタ未登録'
        )
        RETURNING id INTO v_unreg_id;
      END IF;
    ELSE
      BEGIN
        v_tx := public.apply_inventory_transaction(
          v_product_id,
          CASE WHEN p_mode = 1 THEN 'in' ELSE 'out' END,
          p_quantity,
          v_staff,
          '',
          COALESCE(p_comment, ''),
          COALESCE(p_scanned_at, NOW())
        );
        v_tx_id := v_tx.id;
        v_result := 'applied';
        v_message := 'OK';
        IF v_shelf <> '' THEN
          UPDATE public.inventory_transactions
          SET shelf_code = v_shelf
          WHERE id = v_tx_id;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_result := 'failed';
        v_message := SQLERRM;
        v_tx_id := NULL;
      END;
    END IF;
  END IF;

  IF v_line_id IS NULL THEN
    INSERT INTO public.handheld_import_log_lines (
      import_log_id,
      line_number,
      scanned_at,
      device_id,
      mode,
      staff_code,
      shelf_code,
      part_number,
      quantity,
      result,
      result_message,
      inventory_transaction_id,
      unregistered_entry_id,
      line_key
    ) VALUES (
      v_log_id,
      COALESCE(p_line_number, 0),
      p_scanned_at,
      COALESCE(p_line_device_id, ''),
      p_mode,
      v_staff,
      v_shelf,
      v_part,
      p_quantity,
      v_result,
      LEFT(v_message, 500),
      v_tx_id,
      v_unreg_id,
      p_line_key
    );
  ELSE
    UPDATE public.handheld_import_log_lines
    SET
      result = v_result,
      result_message = LEFT(v_message, 500),
      inventory_transaction_id = COALESCE(v_tx_id, inventory_transaction_id),
      unregistered_entry_id = COALESCE(v_unreg_id, unregistered_entry_id),
      staff_code = v_staff,
      shelf_code = v_shelf,
      part_number = v_part,
      quantity = p_quantity,
      mode = p_mode,
      scanned_at = p_scanned_at
    WHERE id = v_line_id;
  END IF;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_existing_result IS NULL OR v_existing_result = 'failed' THEN v_result ELSE 'already' END,
    'result', v_result,
    'message', v_message,
    'importLogId', v_log_id,
    'transactionId', v_tx_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_handheld_stock_line(
  TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, TIMESTAMPTZ, TEXT, SMALLINT, TEXT, TEXT, TEXT, NUMERIC, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_handheld_stock_line(
  TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, TIMESTAMPTZ, TEXT, SMALLINT, TEXT, TEXT, TEXT, NUMERIC, TEXT
) TO service_role;

COMMENT ON FUNCTION public.apply_handheld_stock_line(
  TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, TIMESTAMPTZ, TEXT, SMALLINT, TEXT, TEXT, TEXT, NUMERIC, TEXT
) IS
  'BT-600の1行を一度だけ在庫へ反映する。成功済みは再登録しない。失敗行だけ再実行できる。';

COMMIT;
