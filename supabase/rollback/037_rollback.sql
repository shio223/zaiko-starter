-- ============================================================
-- 037 ロールバック: create/save を 036 相当（received_at 手動指定なし）へ戻す
-- データ行・received_at 列は削除しない。036 は残す。
-- ============================================================

BEGIN;

-- 036 版 create_standalone_emergency（received_at = NOW() 固定）
CREATE OR REPLACE FUNCTION public.create_standalone_emergency(
  p_data JSONB DEFAULT '{}'::JSONB,
  p_member_ids UUID[] DEFAULT ARRAY[]::UUID[]
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_schedule_id UUID;
  v_emergency_id UUID;
  v_date DATE;
  v_member_ids UUID[];
  v_case_owner TEXT;
  v_customer TEXT;
  v_site TEXT;
  v_equipment TEXT;
  v_inspection TEXT;
  v_notes TEXT;
BEGIN
  v_member_ids := public.assert_valid_field_member_ids(p_member_ids);

  v_date := COALESCE(
    NULLIF(btrim(COALESCE(p_data->>'schedule_date', '')), '')::DATE,
    (timezone('Asia/Tokyo', now()))::DATE
  );

  v_customer := btrim(COALESCE(p_data->>'customer_name', ''));
  v_site := btrim(COALESCE(p_data->>'site_name', ''));
  v_equipment := btrim(COALESCE(p_data->>'equipment_name', ''));
  v_inspection := btrim(COALESCE(p_data->>'inspection_type', ''));
  v_notes := COALESCE(p_data->>'notes', '');

  v_case_owner := NULLIF(btrim(COALESCE(p_data->>'case_owner', '')), '');
  IF v_case_owner IS NOT NULL
     AND v_case_owner NOT IN ('衣笠', '蔵元', '深澤', '塩田') THEN
    RAISE EXCEPTION 'invalid case_owner: %', v_case_owner USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.schedules (
    schedule_date, entry_type, customer_name, site_name,
    equipment_name, inspection_type, notes, is_tentative, case_owner
  )
  VALUES (
    v_date, 'visit', v_customer, COALESCE(NULLIF(v_site, ''), '突発'),
    v_equipment, v_inspection, v_notes, FALSE, v_case_owner
  )
  RETURNING id INTO v_schedule_id;

  INSERT INTO public.schedule_emergencies (
    schedule_id, origin, status, started_at, received_at,
    customer_name, site_name, equipment_name, inspection_type, notes
  )
  VALUES (
    v_schedule_id, 'standalone', 'not_started', NULL, NOW(),
    v_customer, v_site, v_equipment, v_inspection, v_notes
  )
  RETURNING id INTO v_emergency_id;

  IF cardinality(v_member_ids) > 0 THEN
    INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
    SELECT v_emergency_id, m.member_id
    FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
    ON CONFLICT (emergency_id, member_id) DO NOTHING;
  END IF;

  PERFORM public.sync_standalone_schedule_from_emergency(v_emergency_id);
  RETURN v_emergency_id;
END;
$$;

-- 036 版 save（received_at 更新なし）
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
  v_status TEXT;
  v_origin TEXT;
  v_schedule_id UUID;
  v_member_ids UUID[];
  v_case_owner TEXT;
BEGIN
  v_member_ids := public.assert_valid_field_member_ids(p_member_ids);

  SELECT e.id, e.status, e.origin, e.schedule_id
  INTO v_id, v_status, v_origin, v_schedule_id
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  FOR UPDATE;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;

  IF v_status = 'in_progress' AND cardinality(v_member_ids) < 1 THEN
    RAISE EXCEPTION 'in-progress emergency requires at least one member'
      USING ERRCODE = '22023';
  END IF;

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
  WHERE e.id = p_id;

  DELETE FROM public.schedule_emergency_assignments
  WHERE emergency_id = v_id
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
  SELECT v_id, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (emergency_id, member_id) DO NOTHING;

  IF v_origin = 'standalone' AND p_data ? 'case_owner' THEN
    v_case_owner := NULLIF(btrim(COALESCE(p_data->>'case_owner', '')), '');
    IF v_case_owner IS NOT NULL
       AND v_case_owner NOT IN ('衣笠', '蔵元', '深澤', '塩田') THEN
      RAISE EXCEPTION 'invalid case_owner: %', v_case_owner USING ERRCODE = '22023';
    END IF;
    UPDATE public.schedules
    SET case_owner = v_case_owner, updated_at = NOW()
    WHERE id = v_schedule_id;
  END IF;

  PERFORM public.sync_standalone_schedule_from_emergency(v_id);
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_standalone_emergency(JSONB, UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_standalone_emergency(JSONB, UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) TO service_role;

COMMIT;
