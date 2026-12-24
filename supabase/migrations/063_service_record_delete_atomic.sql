-- ============================================================
-- 063: サービス実績削除を1トランザクションで行う
--
-- 062 の後に適用する。060 / 061 / 062 は再適用しない。
--   ・実績の非表示、削除履歴、予定の論理削除または機械1台の除外を同時に確定する
--   ・同じ実績への二重実行は、2回目を何もしない
-- 既存の予定編集画面の物理削除は変えない。
-- 戻す: supabase/rollback/063_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.apply_service_record_delete(
  p_record_id UUID,
  p_mode TEXT,
  p_deleted_by TEXT,
  p_calendar_action TEXT,
  p_calendar_snapshot JSONB,
  p_schedule_id UUID,
  p_remaining_units JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_row public.service_records%ROWTYPE;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Tokyo')::DATE;
  v_schedule_date DATE;
  v_deleted_at TIMESTAMPTZ := NOW();
BEGIN
  IF p_record_id IS NULL THEN
    RAISE EXCEPTION '実績が指定されていません。' USING ERRCODE = '22023';
  END IF;
  IF p_mode IS DISTINCT FROM 'record' AND p_mode IS DISTINCT FROM 'record_and_calendar' THEN
    RAISE EXCEPTION '削除方法を確認してください。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
  FROM public.service_records
  WHERE id = p_record_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '実績が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.record_status = 'hidden' THEN
    RETURN 'already_hidden';
  END IF;

  IF p_mode = 'record_and_calendar' THEN
    IF p_calendar_action = 'hide_schedule' THEN
      IF p_schedule_id IS NULL THEN
        RAISE EXCEPTION 'カレンダーの予定が指定されていません。' USING ERRCODE = '22023';
      END IF;
      SELECT schedule_date INTO v_schedule_date
      FROM public.schedules
      WHERE id = p_schedule_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION '紐づくカレンダー予定が見つかりません。' USING ERRCODE = 'P0002';
      END IF;
      IF v_schedule_date < v_today THEN
        RAISE EXCEPTION '昨日以前の予定は削除できません。' USING ERRCODE = '22023';
      END IF;
      UPDATE public.schedules
      SET deleted_at = v_deleted_at,
          deleted_by = COALESCE(p_deleted_by, '')
      WHERE id = p_schedule_id
        AND deleted_at IS NULL;
    ELSIF p_calendar_action = 'remove_machine' THEN
      IF p_schedule_id IS NULL OR p_remaining_units IS NULL THEN
        RAISE EXCEPTION '残す機械情報を確認してください。' USING ERRCODE = '22023';
      END IF;
      SELECT schedule_date INTO v_schedule_date
      FROM public.schedules
      WHERE id = p_schedule_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION '紐づくカレンダー予定が見つかりません。' USING ERRCODE = 'P0002';
      END IF;
      IF v_schedule_date < v_today THEN
        RAISE EXCEPTION '昨日以前の予定は削除できません。' USING ERRCODE = '22023';
      END IF;
      PERFORM public.replace_schedule_equipment_units(ARRAY[p_schedule_id], p_remaining_units);
    ELSIF p_calendar_action = 'cancel_emergency' THEN
      IF v_row.emergency_id IS NULL THEN
        RAISE EXCEPTION '突発予定が見つかりません。' USING ERRCODE = 'P0002';
      END IF;
      PERFORM public.cancel_schedule_emergency(v_row.emergency_id);
    ELSE
      RAISE EXCEPTION 'カレンダー側の削除方法を確認してください。' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.service_records
  SET record_status = 'hidden',
      deleted_at = v_deleted_at,
      deleted_by = COALESCE(p_deleted_by, ''),
      deleted_mode = p_mode,
      deleted_snapshot = to_jsonb(v_row)
  WHERE id = p_record_id
    AND record_status <> 'hidden';

  INSERT INTO public.service_record_deletions (
    record_id, schedule_id, machine_key, emergency_id, source_kind,
    delete_mode, deleted_at, deleted_by, record_snapshot, calendar_snapshot, calendar_action
  ) VALUES (
    v_row.id, v_row.schedule_id, v_row.machine_key, v_row.emergency_id, COALESCE(v_row.source_kind, ''),
    p_mode, v_deleted_at, COALESCE(p_deleted_by, ''), to_jsonb(v_row), p_calendar_snapshot,
    COALESCE(p_calendar_action, '')
  );

  RETURN 'deleted';
END;
$$;

COMMENT ON FUNCTION public.apply_service_record_delete(UUID, TEXT, TEXT, TEXT, JSONB, UUID, JSONB) IS
  'サービス実績を論理削除する。カレンダー同時削除も同一トランザクション。二重実行は already_hidden。';

REVOKE ALL ON FUNCTION public.apply_service_record_delete(UUID, TEXT, TEXT, TEXT, JSONB, UUID, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_service_record_delete(UUID, TEXT, TEXT, TEXT, JSONB, UUID, JSONB)
  TO service_role;

COMMIT;
