-- ============================================================
-- 036 ロールバック（突発 origin / started_at / status を戻す）
-- 手順: このファイルを SQL Editor で実行。在庫・端末は触らない。
-- データ行（突発・担当）は削除しない。列と新規 RPC のみ戻す。
-- ============================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_schedule_emergencies_sync_status ON public.schedule_emergencies;
DROP FUNCTION IF EXISTS public.tg_schedule_emergencies_sync_status();
DROP FUNCTION IF EXISTS public.sync_standalone_schedule_from_emergency(UUID);
DROP FUNCTION IF EXISTS public.assert_valid_field_member_ids(UUID[]);
DROP FUNCTION IF EXISTS public.create_standalone_emergency(JSONB, UUID[]);
DROP FUNCTION IF EXISTS public.begin_schedule_emergency(UUID, UUID[]);
DROP FUNCTION IF EXISTS public.unbegin_schedule_emergency(UUID);

-- --- 023 相当に関数を戻す ---
CREATE OR REPLACE FUNCTION public.start_schedule_emergency(p_schedule_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_entry_type TEXT;
  v_returned_at TIMESTAMPTZ;
  v_id UUID;
BEGIN
  SELECT s.entry_type, s.returned_at
  INTO v_entry_type, v_returned_at
  FROM public.schedules AS s
  WHERE s.id = p_schedule_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'schedule not found: %', p_schedule_id USING ERRCODE = 'P0002';
  END IF;

  SELECT e.id INTO v_id
  FROM public.schedule_emergencies AS e
  WHERE e.schedule_id = p_schedule_id;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  IF v_entry_type <> 'visit' THEN
    RAISE EXCEPTION 'only visit schedules can have an emergency: %', p_schedule_id
      USING ERRCODE = '22023';
  END IF;

  IF v_returned_at IS NOT NULL THEN
    RAISE EXCEPTION 'schedule already returned: %', p_schedule_id USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.schedule_emergencies (schedule_id)
  VALUES (p_schedule_id)
  ON CONFLICT (schedule_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT e.id INTO v_id
    FROM public.schedule_emergencies AS e
    WHERE e.schedule_id = p_schedule_id;
    RETURN v_id;
  END IF;

  INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
  SELECT v_id, a.member_id
  FROM public.schedule_assignments AS a
  WHERE a.schedule_id = p_schedule_id
  ON CONFLICT (emergency_id, member_id) DO NOTHING;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_schedule_emergency(
  p_id UUID,
  p_data JSONB,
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
  UPDATE public.schedule_emergencies AS e
  SET
    customer_name = CASE WHEN p_data ? 'customer_name'
      THEN btrim(COALESCE(p_data->>'customer_name', '')) ELSE e.customer_name END,
    site_name = CASE WHEN p_data ? 'site_name'
      THEN btrim(COALESCE(p_data->>'site_name', '')) ELSE e.site_name END,
    equipment_name = CASE WHEN p_data ? 'equipment_name'
      THEN btrim(COALESCE(p_data->>'equipment_name', '')) ELSE e.equipment_name END,
    inspection_type = CASE WHEN p_data ? 'inspection_type'
      THEN btrim(COALESCE(p_data->>'inspection_type', '')) ELSE e.inspection_type END,
    notes = CASE WHEN p_data ? 'notes'
      THEN COALESCE(p_data->>'notes', '') ELSE e.notes END
  WHERE e.id = p_id
  RETURNING e.id INTO v_id;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.schedule_emergency_assignments
  WHERE emergency_id = v_id
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
  SELECT v_id, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (emergency_id, member_id) DO NOTHING;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_schedule_emergency_returned(
  p_id UUID,
  p_returned BOOLEAN
)
RETURNS TABLE (id UUID, returned_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
BEGIN
  IF p_returned IS NULL THEN
    RAISE EXCEPTION 'p_returned is required' USING ERRCODE = '22004';
  END IF;

  RETURN QUERY
  UPDATE public.schedule_emergencies AS e
  SET returned_at = CASE
    WHEN p_returned THEN COALESCE(e.returned_at, NOW())
    ELSE NULL
  END
  WHERE e.id = p_id
  RETURNING e.id, e.returned_at;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_schedule_emergency(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_id UUID;
BEGIN
  DELETE FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  RETURNING e.id INTO v_id;

  RETURN v_id IS NOT NULL;
END;
$$;

ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_origin_check;
ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_status_check;
ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_status_returned_check;
ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_status_not_started_check;
ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_started_returned_check;
ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_return_requires_start_check;

ALTER TABLE public.schedule_emergencies
  DROP COLUMN IF EXISTS origin,
  DROP COLUMN IF EXISTS started_at,
  DROP COLUMN IF EXISTS received_at,
  DROP COLUMN IF EXISTS status;

-- 028 方針: service_role のみ
REVOKE ALL ON FUNCTION public.start_schedule_emergency(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_schedule_emergency(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_schedule_emergency(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_schedule_emergency(UUID) TO service_role;

COMMIT;
