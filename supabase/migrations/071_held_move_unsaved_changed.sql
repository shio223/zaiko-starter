-- ============================================================
-- 071: 保留工事へ移すとき、未保存の予定変更理由も同一トランザクションで引き継ぐ
--
-- 067 の後に適用する。064 / 065 / 066 / 067 / 068 / 069 は再適用しない。
-- 070 は本ファイルの前提にしない。
--   ・move_schedule_unit_to_held_work に任意の予定変更フラグ・理由を追加する
--   ・指定があれば機器行へ書いてから保留工事へコピーする
--   ・2引数の既存呼び出しは従来どおり動く
--   ・移動の原子性・二重移動防止は維持する
-- 戻す: supabase/rollback/071_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

DROP FUNCTION IF EXISTS public.move_schedule_unit_to_held_work(UUID, UUID);

CREATE OR REPLACE FUNCTION public.move_schedule_unit_to_held_work(
  p_schedule_id UUID,
  p_machine_key UUID,
  p_schedule_changed BOOLEAN DEFAULT NULL,
  p_schedule_changed_reason TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_schedule public.schedules%ROWTYPE;
  v_unit public.schedule_equipment_units%ROWTYPE;
  v_held UUID;
  v_today DATE;
  v_remain INTEGER;
  v_first public.schedule_equipment_units%ROWTYPE;
  v_second public.schedule_equipment_units%ROWTYPE;
  v_units JSONB;
  v_changed BOOLEAN;
  v_reason TEXT;
BEGIN
  IF p_schedule_id IS NULL OR p_machine_key IS NULL THEN
    RAISE EXCEPTION '予定と機器を指定してください。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_schedule
  FROM public.schedules
  WHERE id = p_schedule_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '予定が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  IF v_schedule.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'この予定はすでに非表示です。' USING ERRCODE = '22023';
  END IF;
  IF v_schedule.entry_type IS DISTINCT FROM 'visit' THEN
    RAISE EXCEPTION 'お客様先の機器だけ保留工事へ移せます。' USING ERRCODE = '22023';
  END IF;

  v_today := (NOW() AT TIME ZONE 'Asia/Tokyo')::DATE;
  IF v_schedule.schedule_date < v_today THEN
    RAISE EXCEPTION '昨日以前の予定は削除できません。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_unit
  FROM public.schedule_equipment_units
  WHERE schedule_id = p_schedule_id
    AND machine_key = p_machine_key
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の機器が見つかりません。' USING ERRCODE = 'P0002';
  END IF;

  IF v_unit.moved_at IS NOT NULL AND v_unit.held_work_id IS NOT NULL THEN
    RETURN v_unit.held_work_id;
  END IF;

  SELECT id INTO v_held
  FROM public.held_works
  WHERE source_schedule_id = p_schedule_id
    AND source_machine_key = p_machine_key;
  IF FOUND THEN
    UPDATE public.schedule_equipment_units
    SET moved_at = COALESCE(moved_at, NOW()), held_work_id = v_held
    WHERE id = v_unit.id;
    RETURN v_held;
  END IF;

  IF p_schedule_changed IS NOT NULL THEN
    v_changed := COALESCE(p_schedule_changed, FALSE);
    v_reason := CASE WHEN v_changed THEN btrim(COALESCE(p_schedule_changed_reason, '')) ELSE '' END;
    UPDATE public.schedule_equipment_units
    SET
      schedule_changed = v_changed,
      schedule_changed_reason = v_reason
    WHERE id = v_unit.id;
    v_unit.schedule_changed := v_changed;
    v_unit.schedule_changed_reason := v_reason;
  END IF;

  v_units := jsonb_build_array(jsonb_build_object(
    'unit_index', 1,
    'equipment_name', COALESCE(v_unit.equipment_name, ''),
    'machine_number', COALESCE(v_unit.machine_number, ''),
    'facility_name', COALESCE(v_unit.facility_name, ''),
    'inspection_type', COALESCE(v_unit.inspection_type, ''),
    'member_ids', COALESCE(to_jsonb(v_unit.member_ids), '[]'::jsonb),
    'machine_key', v_unit.machine_key,
    'schedule_changed', COALESCE(v_unit.schedule_changed, FALSE),
    'schedule_changed_reason', COALESCE(v_unit.schedule_changed_reason, '')
  ));

  INSERT INTO public.held_works (
    customer_name, site_name, notes, red_note, case_owner,
    is_tentative, is_remaining, member_ids, equipment_units,
    source_schedule_id, source_machine_key, source_unit_index, source_schedule_date,
    schedule_changed, schedule_changed_reason
  ) VALUES (
    COALESCE(v_schedule.customer_name, ''),
    COALESCE(v_schedule.site_name, ''),
    COALESCE(v_schedule.notes, ''),
    COALESCE(v_schedule.red_note, ''),
    v_schedule.case_owner,
    COALESCE(v_schedule.is_tentative, FALSE),
    COALESCE(v_schedule.is_remaining, FALSE),
    COALESCE(v_unit.member_ids, '{}'::uuid[]),
    v_units,
    p_schedule_id,
    p_machine_key,
    v_unit.unit_index,
    v_schedule.schedule_date,
    COALESCE(v_unit.schedule_changed, FALSE),
    COALESCE(v_unit.schedule_changed_reason, '')
  )
  RETURNING id INTO v_held;

  UPDATE public.schedule_equipment_units
  SET moved_at = NOW(), held_work_id = v_held
  WHERE id = v_unit.id;

  WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY unit_index, created_at) AS next_index
    FROM public.schedule_equipment_units
    WHERE schedule_id = p_schedule_id
      AND moved_at IS NULL
  )
  UPDATE public.schedule_equipment_units u
  SET unit_index = ranked.next_index
  FROM ranked
  WHERE u.id = ranked.id
    AND u.unit_index IS DISTINCT FROM ranked.next_index;

  SELECT COUNT(*)::INTEGER INTO v_remain
  FROM public.schedule_equipment_units
  WHERE schedule_id = p_schedule_id
    AND moved_at IS NULL;

  IF v_remain < 1 THEN
    UPDATE public.schedules
    SET deleted_at = NOW()
    WHERE id = p_schedule_id
      AND deleted_at IS NULL;
    RETURN v_held;
  END IF;

  SELECT * INTO v_first
  FROM public.schedule_equipment_units
  WHERE schedule_id = p_schedule_id
    AND moved_at IS NULL
    AND unit_index = 1;

  SELECT * INTO v_second
  FROM public.schedule_equipment_units
  WHERE schedule_id = p_schedule_id
    AND moved_at IS NULL
    AND unit_index = 2;

  UPDATE public.schedules
  SET
    equipment_name = COALESCE(v_first.equipment_name, ''),
    inspection_type = COALESCE(v_first.inspection_type, ''),
    equipment_name_2 = COALESCE(v_second.equipment_name, ''),
    inspection_type_2 = CASE
      WHEN COALESCE(v_second.equipment_name, '') = '' THEN ''
      ELSE COALESCE(v_second.inspection_type, '')
    END,
    equipment2_member_ids = CASE
      WHEN COALESCE(v_second.equipment_name, '') = '' THEN '{}'::uuid[]
      ELSE COALESCE(v_second.member_ids, '{}'::uuid[])
    END,
    schedule_changed = EXISTS (
      SELECT 1
      FROM public.schedule_equipment_units u
      WHERE u.schedule_id = p_schedule_id
        AND u.moved_at IS NULL
        AND u.schedule_changed
    ),
    schedule_changed_reason = COALESCE((
      SELECT u.schedule_changed_reason
      FROM public.schedule_equipment_units u
      WHERE u.schedule_id = p_schedule_id
        AND u.moved_at IS NULL
        AND u.schedule_changed
      ORDER BY u.unit_index
      LIMIT 1
    ), '')
  WHERE id = p_schedule_id;

  RETURN v_held;
END;
$$;

COMMENT ON FUNCTION public.move_schedule_unit_to_held_work(UUID, UUID, BOOLEAN, TEXT) IS
  '対象機器を保留工事へ移す。未保存の予定変更も同一トランザクションで引き継ぐ。移動済み行は残す。';

REVOKE ALL ON FUNCTION public.move_schedule_unit_to_held_work(UUID, UUID, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_schedule_unit_to_held_work(UUID, UUID, BOOLEAN, TEXT)
  TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
