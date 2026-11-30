-- ============================================================
-- 022 のロールバック: 赤文字メモ・紙スキャンの二重登録防止を取り除く
--
-- 注意:
--   ・schedules.red_note（赤文字メモ）の内容は削除されます。
--     残したい場合は、先に備考（notes）へ移すなどしてから実行してください。
--   ・schedules.scan_key（紙スキャンの用紙ID）は削除されます。予定そのものは削除しません。
--   ・save_schedule は 018 の内容に戻します。
--   ・022 を戻したあとも、画面は赤文字メモを備考に含めて保存する方式で動きます。
-- ============================================================

BEGIN;

DROP FUNCTION IF EXISTS public.save_scanned_schedule(UUID, JSONB, UUID[]);

-- save_schedule を 018 版に戻す
CREATE OR REPLACE FUNCTION public.save_schedule(
  p_id UUID,
  p_schedule JSONB,
  p_member_ids UUID[]
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_id UUID;
  v_member_ids UUID[] := COALESCE(p_member_ids, ARRAY[]::UUID[]);
BEGIN
  IF p_id IS NULL THEN
    INSERT INTO schedules (
      schedule_date,
      entry_type,
      customer_name,
      site_name,
      equipment_name,
      inspection_type,
      start_time,
      end_time,
      notes,
      source_type,
      source_id
    )
    VALUES (
      (p_schedule->>'schedule_date')::DATE,
      COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit'),
      btrim(COALESCE(p_schedule->>'customer_name', '')),
      btrim(COALESCE(p_schedule->>'site_name', '')),
      btrim(COALESCE(p_schedule->>'equipment_name', '')),
      btrim(COALESCE(p_schedule->>'inspection_type', '')),
      NULLIF(p_schedule->>'start_time', '')::TIME,
      NULLIF(p_schedule->>'end_time', '')::TIME,
      COALESCE(p_schedule->>'notes', ''),
      'manual',
      NULL
    )
    RETURNING id INTO v_id;
  ELSE
    UPDATE schedules
    SET
      schedule_date = (p_schedule->>'schedule_date')::DATE,
      entry_type = COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit'),
      customer_name = btrim(COALESCE(p_schedule->>'customer_name', '')),
      site_name = CASE
        WHEN p_schedule ? 'site_name'
          THEN btrim(COALESCE(p_schedule->>'site_name', ''))
        ELSE site_name
      END,
      equipment_name = btrim(COALESCE(p_schedule->>'equipment_name', '')),
      inspection_type = btrim(COALESCE(p_schedule->>'inspection_type', '')),
      start_time = NULLIF(p_schedule->>'start_time', '')::TIME,
      end_time = NULLIF(p_schedule->>'end_time', '')::TIME,
      notes = COALESCE(p_schedule->>'notes', ''),
      -- 右辺の schedule_date / returned_at は更新前の値
      returned_at = CASE
        WHEN schedule_date IS DISTINCT FROM (p_schedule->>'schedule_date')::DATE THEN NULL
        WHEN COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit') <> 'visit' THEN NULL
        ELSE returned_at
      END
    WHERE id = p_id
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
      RAISE EXCEPTION 'schedule not found: %', p_id USING ERRCODE = 'P0002';
    END IF;
  END IF;

  DELETE FROM schedule_assignments
  WHERE schedule_id = v_id
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO schedule_assignments (schedule_id, member_id)
  SELECT v_id, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (schedule_id, member_id) DO NOTHING;

  RETURN v_id;
END;
$$;

DROP INDEX IF EXISTS public.schedules_scan_key_unique;
ALTER TABLE public.schedules DROP COLUMN IF EXISTS scan_key;
ALTER TABLE public.schedules DROP COLUMN IF EXISTS red_note;

COMMIT;

NOTIFY pgrst, 'reload schema';
