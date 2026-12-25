-- 070 戻し。論理削除列とゴミ箱を外し、保留移動関数は 071 の4引数定義へ戻す。
-- 066〜069・071・072 は再適用しない。
-- 論理削除済み行は残る。deleted_at 列を外すと、隠していた行が再び表示される。
-- 業務データの物理削除はしない。
BEGIN;

CREATE OR REPLACE FUNCTION public.sync_schedule_equipment_units_from_legacy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_max_index INTEGER := 0;
BEGIN
  IF current_setting('zaiko.replacing_equipment_units', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF NEW.entry_type IS DISTINCT FROM 'visit' THEN
    DELETE FROM public.schedule_equipment_units
    WHERE schedule_id = NEW.id
      AND moved_at IS NULL;
    RETURN NEW;
  END IF;

  INSERT INTO public.schedule_equipment_units (
    schedule_id, unit_index, equipment_name, inspection_type, member_ids
  ) VALUES (
    NEW.id, 1, COALESCE(NEW.equipment_name, ''), COALESCE(NEW.inspection_type, ''), '{}'::uuid[]
  )
  ON CONFLICT (schedule_id, unit_index) WHERE moved_at IS NULL DO UPDATE
  SET
    equipment_name = EXCLUDED.equipment_name,
    inspection_type = EXCLUDED.inspection_type,
    updated_at = NOW();

  SELECT COALESCE(MAX(u.unit_index), 0) INTO v_max_index
  FROM public.schedule_equipment_units u
  WHERE u.schedule_id = NEW.id
    AND u.moved_at IS NULL;

  IF btrim(COALESCE(NEW.equipment_name_2, '')) = '' THEN
    IF v_max_index >= 3 THEN
      RAISE EXCEPTION
        'cannot reduce equipment units via legacy columns while 3 or more units exist; use the new schedule UI'
        USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.schedule_equipment_units
    WHERE schedule_id = NEW.id
      AND moved_at IS NULL
      AND unit_index >= 2;
  ELSE
    INSERT INTO public.schedule_equipment_units (
      schedule_id, unit_index, equipment_name, inspection_type, member_ids
    ) VALUES (
      NEW.id,
      2,
      COALESCE(NEW.equipment_name_2, ''),
      COALESCE(NEW.inspection_type_2, ''),
      COALESCE(NEW.equipment2_member_ids, '{}'::uuid[])
    )
    ON CONFLICT (schedule_id, unit_index) WHERE moved_at IS NULL DO UPDATE
    SET
      equipment_name = EXCLUDED.equipment_name,
      inspection_type = EXCLUDED.inspection_type,
      member_ids = EXCLUDED.member_ids,
      updated_at = NOW();
  END IF;

  RETURN NEW;
END;
$$;

ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS source_schedule_id UUID;
ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS source_machine_key UUID;
ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS source_unit_index INTEGER;
ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS source_schedule_date DATE;
ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS schedule_changed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS schedule_changed_reason TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS held_works_source_unit_uidx
  ON public.held_works (source_schedule_id, source_machine_key)
  WHERE source_schedule_id IS NOT NULL AND source_machine_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.replace_schedule_equipment_units(
  p_schedule_ids UUID[],
  p_units JSONB
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_elem JSONB;
  v_index INTEGER;
  v_name TEXT;
  v_insp TEXT;
  v_number TEXT;
  v_facility TEXT;
  v_changed BOOLEAN;
  v_reason TEXT;
  v_members UUID[];
  v_member UUID;
  v_name1 TEXT := '';
  v_insp1 TEXT := '';
  v_name2 TEXT := '';
  v_insp2 TEXT := '';
  v_mem2 UUID[] := '{}';
  v_seen INTEGER[] := '{}';
  v_sorted INTEGER[];
  v_expected INTEGER[];
  v_count INTEGER;
  v_non_visit INTEGER;
  v_prev UUID[];
  v_active BOOLEAN;
  v_member_name TEXT;
  v_is_office BOOLEAN;
  v_key UUID;
  v_key_text TEXT;
  v_any_key BOOLEAN := FALSE;
  v_seen_keys UUID[] := '{}';
  v_existing_key UUID;
  v_prev_number TEXT;
  v_prev_facility TEXT;
  v_prev_changed BOOLEAN;
  v_prev_reason TEXT;
BEGIN
  IF p_schedule_ids IS NULL OR cardinality(p_schedule_ids) IS NULL OR cardinality(p_schedule_ids) < 1 THEN
    RETURN;
  END IF;
  IF p_units IS NULL OR jsonb_typeof(p_units) <> 'array' THEN
    RAISE EXCEPTION 'units must be a JSON array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_units) < 1 THEN
    RAISE EXCEPTION 'units required' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_units) > 20 THEN
    RAISE EXCEPTION 'too many units' USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_non_visit
  FROM public.schedules s
  WHERE s.id = ANY (p_schedule_ids)
    AND s.entry_type IS DISTINCT FROM 'visit';
  IF v_non_visit > 0 THEN
    RAISE EXCEPTION 'equipment units are only allowed on visit schedules' USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_count
  FROM public.schedules s
  WHERE s.id = ANY (p_schedule_ids);
  IF v_count <> cardinality(p_schedule_ids) THEN
    RAISE EXCEPTION 'schedule not found for equipment units' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
  FROM public.schedules s
  WHERE s.id = ANY (p_schedule_ids)
  FOR UPDATE;

  CREATE TEMP TABLE IF NOT EXISTS _zaiko_prev_unit_members (
    schedule_id UUID NOT NULL,
    unit_index INTEGER NOT NULL,
    member_ids UUID[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (schedule_id, unit_index)
  ) ON COMMIT DROP;
  DELETE FROM _zaiko_prev_unit_members WHERE schedule_id IS NOT NULL;
  INSERT INTO _zaiko_prev_unit_members (schedule_id, unit_index, member_ids)
  SELECT u.schedule_id, u.unit_index, COALESCE(u.member_ids, '{}'::uuid[])
  FROM public.schedule_equipment_units u
  WHERE u.schedule_id = ANY (p_schedule_ids)
    AND u.moved_at IS NULL;

  DROP TABLE IF EXISTS _zaiko_prev_unit_keys;
  CREATE TEMP TABLE _zaiko_prev_unit_keys (
    schedule_id UUID NOT NULL,
    unit_index INTEGER NOT NULL,
    machine_key UUID NOT NULL,
    machine_number TEXT NOT NULL DEFAULT '',
    facility_name TEXT NOT NULL DEFAULT '',
    schedule_changed BOOLEAN NOT NULL DEFAULT FALSE,
    schedule_changed_reason TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (schedule_id, unit_index)
  ) ON COMMIT DROP;
  DELETE FROM _zaiko_prev_unit_keys WHERE schedule_id IS NOT NULL;
  INSERT INTO _zaiko_prev_unit_keys (
    schedule_id, unit_index, machine_key, machine_number, facility_name, schedule_changed, schedule_changed_reason
  )
  SELECT
    u.schedule_id,
    u.unit_index,
    u.machine_key,
    COALESCE(u.machine_number, ''),
    COALESCE(u.facility_name, ''),
    COALESCE(u.schedule_changed, FALSE),
    COALESCE(u.schedule_changed_reason, '')
  FROM public.schedule_equipment_units u
  WHERE u.schedule_id = ANY (p_schedule_ids)
    AND u.moved_at IS NULL;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(p_units)
  LOOP
    BEGIN
      v_index := (v_elem->>'unit_index')::INTEGER;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid unit_index' USING ERRCODE = '22023';
    END;
    IF v_index IS NULL OR v_index < 1 OR v_index > 20 THEN
      RAISE EXCEPTION 'unit_index out of range' USING ERRCODE = '22023';
    END IF;
    IF v_index = ANY (v_seen) THEN
      RAISE EXCEPTION 'duplicate unit_index' USING ERRCODE = '22023';
    END IF;
    v_seen := array_append(v_seen, v_index);

    v_name := btrim(COALESCE(v_elem->>'equipment_name', ''));
    v_insp := btrim(COALESCE(v_elem->>'inspection_type', ''));
    IF v_index >= 2 AND v_name = '' THEN
      RAISE EXCEPTION 'equipment_name required for unit_index >= 2' USING ERRCODE = '22023';
    END IF;

    v_key_text := btrim(COALESCE(v_elem->>'machine_key', ''));
    IF v_key_text <> '' THEN
      BEGIN
        v_key := v_key_text::uuid;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'invalid machine_key' USING ERRCODE = '22023';
      END;
      IF v_key = ANY (v_seen_keys) THEN
        RAISE EXCEPTION 'duplicate machine_key' USING ERRCODE = '22023';
      END IF;
      v_seen_keys := array_append(v_seen_keys, v_key);
      v_any_key := TRUE;
    END IF;

    SELECT COALESCE(array_agg(DISTINCT x::uuid), '{}'::uuid[])
      INTO v_members
    FROM jsonb_array_elements_text(COALESCE(v_elem->'member_ids', '[]'::jsonb)) AS t(x)
    WHERE btrim(x) <> '';

    IF v_index = 1 THEN
      v_name1 := v_name;
      v_insp1 := v_insp;
    ELSIF v_index = 2 THEN
      v_name2 := v_name;
      v_insp2 := v_insp;
      v_mem2 := v_members;
    END IF;
  END LOOP;

  IF NOT (1 = ANY (v_seen)) THEN
    RAISE EXCEPTION 'unit_index 1 required' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(x ORDER BY x) INTO v_sorted FROM unnest(v_seen) AS x;
  SELECT array_agg(g ORDER BY g) INTO v_expected
  FROM generate_series(1, cardinality(v_seen)) AS g;
  IF v_sorted IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'unit_index must be consecutive starting at 1' USING ERRCODE = '22023';
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(p_units)
  LOOP
    v_index := (v_elem->>'unit_index')::INTEGER;
    SELECT COALESCE(array_agg(DISTINCT x::uuid), '{}'::uuid[])
      INTO v_members
    FROM jsonb_array_elements_text(COALESCE(v_elem->'member_ids', '[]'::jsonb)) AS t(x)
    WHERE btrim(x) <> '';

    FOREACH v_id IN ARRAY p_schedule_ids
    LOOP
      SELECT pm.member_ids INTO v_prev
      FROM _zaiko_prev_unit_members pm
      WHERE pm.schedule_id = v_id AND pm.unit_index = v_index;
      v_prev := COALESCE(v_prev, '{}'::uuid[]);

      FOREACH v_member IN ARRAY COALESCE(v_members, '{}'::uuid[])
      LOOP
        SELECT m.is_active, btrim(m.name)
          INTO v_active, v_member_name
        FROM public.schedule_members m
        WHERE m.id = v_member;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'unknown member_id in equipment unit' USING ERRCODE = '22023';
        END IF;
        v_is_office := v_member_name IN ('衣笠', '蔵元', '深澤', '塩田');
        IF (NOT COALESCE(v_active, FALSE) OR v_is_office)
           AND NOT (v_member = ANY (v_prev)) THEN
          RAISE EXCEPTION
            'inactive or office staff cannot be newly assigned to equipment unit'
            USING ERRCODE = '22023';
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;

  PERFORM set_config('zaiko.replacing_equipment_units', '1', true);

  FOREACH v_id IN ARRAY p_schedule_ids
  LOOP
    DELETE FROM public.schedule_equipment_units
    WHERE schedule_id = v_id
      AND moved_at IS NULL;

    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_units)
    LOOP
      v_index := (v_elem->>'unit_index')::INTEGER;
      v_name := btrim(COALESCE(v_elem->>'equipment_name', ''));
      v_insp := btrim(COALESCE(v_elem->>'inspection_type', ''));
      SELECT COALESCE(array_agg(DISTINCT x::uuid), '{}'::uuid[])
        INTO v_members
      FROM jsonb_array_elements_text(COALESCE(v_elem->'member_ids', '[]'::jsonb)) AS t(x)
      WHERE btrim(x) <> '';

      v_key := NULL;
      v_key_text := btrim(COALESCE(v_elem->>'machine_key', ''));
      IF v_key_text <> '' THEN
        v_key := v_key_text::uuid;
        SELECT pk.machine_key INTO v_existing_key
        FROM _zaiko_prev_unit_keys pk
        WHERE pk.schedule_id = v_id AND pk.machine_key = v_key;
        IF NOT FOUND THEN
          v_key := NULL;
        END IF;
      ELSIF NOT v_any_key THEN
        SELECT pk.machine_key INTO v_existing_key
        FROM _zaiko_prev_unit_keys pk
        WHERE pk.schedule_id = v_id AND pk.unit_index = v_index;
        IF FOUND THEN
          v_key := v_existing_key;
        END IF;
      END IF;

      IF v_elem ? 'machine_number' THEN
        v_number := btrim(COALESCE(v_elem->>'machine_number', ''));
      ELSE
        v_prev_number := '';
        IF v_key IS NOT NULL THEN
          SELECT pk.machine_number INTO v_prev_number
          FROM _zaiko_prev_unit_keys pk
          WHERE pk.schedule_id = v_id AND pk.machine_key = v_key;
        ELSE
          SELECT pk.machine_number INTO v_prev_number
          FROM _zaiko_prev_unit_keys pk
          WHERE pk.schedule_id = v_id AND pk.unit_index = v_index;
        END IF;
        v_number := COALESCE(v_prev_number, '');
      END IF;

      IF v_elem ? 'facility_name' THEN
        v_facility := btrim(COALESCE(v_elem->>'facility_name', ''));
      ELSE
        v_prev_facility := '';
        IF v_key IS NOT NULL THEN
          SELECT pk.facility_name INTO v_prev_facility
          FROM _zaiko_prev_unit_keys pk
          WHERE pk.schedule_id = v_id AND pk.machine_key = v_key;
        ELSE
          SELECT pk.facility_name INTO v_prev_facility
          FROM _zaiko_prev_unit_keys pk
          WHERE pk.schedule_id = v_id AND pk.unit_index = v_index;
        END IF;
        v_facility := COALESCE(v_prev_facility, '');
      END IF;

      IF v_elem ? 'schedule_changed' THEN
        v_changed := COALESCE((v_elem->>'schedule_changed')::BOOLEAN, FALSE);
        v_reason := CASE WHEN v_changed THEN btrim(COALESCE(v_elem->>'schedule_changed_reason', '')) ELSE '' END;
      ELSE
        v_prev_changed := FALSE;
        v_prev_reason := '';
        IF v_key IS NOT NULL THEN
          SELECT pk.schedule_changed, pk.schedule_changed_reason
            INTO v_prev_changed, v_prev_reason
          FROM _zaiko_prev_unit_keys pk
          WHERE pk.schedule_id = v_id AND pk.machine_key = v_key;
        ELSE
          SELECT pk.schedule_changed, pk.schedule_changed_reason
            INTO v_prev_changed, v_prev_reason
          FROM _zaiko_prev_unit_keys pk
          WHERE pk.schedule_id = v_id AND pk.unit_index = v_index;
        END IF;
        v_changed := COALESCE(v_prev_changed, FALSE);
        v_reason := CASE WHEN v_changed THEN COALESCE(v_prev_reason, '') ELSE '' END;
      END IF;

      INSERT INTO public.schedule_equipment_units (
        schedule_id, unit_index, equipment_name, inspection_type, member_ids, machine_key,
        machine_number, facility_name, schedule_changed, schedule_changed_reason
      ) VALUES (
        v_id,
        v_index,
        v_name,
        v_insp,
        COALESCE(v_members, '{}'::uuid[]),
        COALESCE(v_key, gen_random_uuid()),
        COALESCE(v_number, ''),
        COALESCE(v_facility, ''),
        COALESCE(v_changed, FALSE),
        COALESCE(v_reason, '')
      );
    END LOOP;
  END LOOP;

  IF NOT (2 = ANY (v_seen)) THEN
    v_name2 := '';
    v_insp2 := '';
    v_mem2 := '{}';
  END IF;

  UPDATE public.schedules
  SET
    equipment_name = v_name1,
    inspection_type = v_insp1,
    equipment_name_2 = v_name2,
    inspection_type_2 = CASE WHEN v_name2 = '' THEN '' ELSE v_insp2 END,
    equipment2_member_ids = CASE
      WHEN v_name2 = '' THEN '{}'::uuid[]
      ELSE COALESCE(v_mem2, '{}'::uuid[])
    END
  WHERE id = ANY (p_schedule_ids);

  PERFORM set_config('zaiko.replacing_equipment_units', '0', true);
END;
$$;

COMMENT ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB) IS
  '機器スロット置換。machine_key・機械番号・設備名・機器単位の予定変更を維持する。移動済み行は残す。';

REVOKE ALL ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  TO service_role;

DROP FUNCTION IF EXISTS public.move_schedule_unit_to_held_work(UUID, UUID);
DROP FUNCTION IF EXISTS public.move_schedule_unit_to_held_work(UUID, UUID, BOOLEAN, TEXT);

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

-- 保留工事の日程確定で、設備名・機械番号・予定変更を新しい予定へ残す。

CREATE OR REPLACE FUNCTION public.promote_held_work(p_id UUID, p_dates DATE[])
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  held public.held_works%ROWTYPE;
  v_dates DATE[];
  v_count INTEGER;
  v_series UUID;
  v_first UUID;
  v_ids UUID[] := '{}';
  v_id UUID;
  v_date DATE;
  v_index INTEGER := 0;
  v_name1 TEXT := '';
  v_insp1 TEXT := '';
  v_name2 TEXT := '';
  v_insp2 TEXT := '';
  v_mem2 UUID[] := '{}';
  v_unit JSONB;
  v_mem TEXT;
  v_changed BOOLEAN := FALSE;
  v_reason TEXT := '';
BEGIN
  IF p_dates IS NULL OR cardinality(p_dates) IS NULL OR cardinality(p_dates) < 1 THEN
    RAISE EXCEPTION '日付を選んでください。' USING ERRCODE = '22023';
  END IF;
  SELECT ARRAY(SELECT DISTINCT d FROM unnest(p_dates) AS d ORDER BY d) INTO v_dates;
  v_count := cardinality(v_dates);
  IF v_count > 31 THEN
    RAISE EXCEPTION '作業日は31日以内にしてください。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO held FROM public.held_works WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '保留工事が見つかりません。' USING ERRCODE = 'P0002';
  END IF;

  FOR v_unit IN SELECT value FROM jsonb_array_elements(COALESCE(held.equipment_units, '[]'::jsonb))
  LOOP
    IF (v_unit->>'unit_index')::INT = 1 THEN
      v_name1 := COALESCE(v_unit->>'equipment_name', '');
      v_insp1 := COALESCE(v_unit->>'inspection_type', '');
    ELSIF (v_unit->>'unit_index')::INT = 2 THEN
      v_name2 := COALESCE(v_unit->>'equipment_name', '');
      v_insp2 := COALESCE(v_unit->>'inspection_type', '');
      v_mem2 := '{}';
      FOR v_mem IN SELECT value FROM jsonb_array_elements_text(COALESCE(v_unit->'member_ids', '[]'::jsonb))
      LOOP
        v_mem2 := v_mem2 || v_mem::uuid;
      END LOOP;
    END IF;
    IF COALESCE((v_unit->>'schedule_changed')::BOOLEAN, FALSE) THEN
      v_changed := TRUE;
      IF v_reason = '' THEN
        v_reason := COALESCE(v_unit->>'schedule_changed_reason', '');
      END IF;
    END IF;
  END LOOP;

  IF COALESCE(held.schedule_changed, FALSE) THEN
    v_changed := TRUE;
    IF v_reason = '' THEN
      v_reason := COALESCE(held.schedule_changed_reason, '');
    END IF;
  END IF;

  IF v_count > 1 THEN
    v_series := gen_random_uuid();
  END IF;

  FOREACH v_date IN ARRAY v_dates LOOP
    v_index := v_index + 1;
    INSERT INTO public.schedules (
      schedule_date, entry_type, customer_name, site_name,
      equipment_name, inspection_type,
      equipment_name_2, inspection_type_2, equipment2_member_ids,
      notes, red_note, case_owner,
      is_tentative, is_remaining, sales_completed, is_factory_work,
      series_id, series_start, series_end, series_index, series_length,
      source_type, schedule_changed, schedule_changed_reason
    ) VALUES (
      v_date, 'visit', held.customer_name, held.site_name,
      v_name1, v_insp1,
      v_name2, v_insp2, v_mem2,
      held.notes, held.red_note, held.case_owner,
      held.is_tentative, held.is_remaining, FALSE, FALSE,
      v_series,
      CASE WHEN v_count > 1 THEN v_dates[1] ELSE NULL END,
      CASE WHEN v_count > 1 THEN v_dates[v_count] ELSE NULL END,
      CASE WHEN v_count > 1 THEN v_index ELSE NULL END,
      CASE WHEN v_count > 1 THEN v_count ELSE NULL END,
      'manual',
      v_changed,
      CASE WHEN v_changed THEN v_reason ELSE '' END
    ) RETURNING id INTO v_id;
    v_ids := v_ids || v_id;
    IF v_first IS NULL THEN
      v_first := v_id;
    END IF;

    INSERT INTO public.schedule_assignments (schedule_id, member_id)
    SELECT v_id, member_id
    FROM unnest(COALESCE(held.member_ids, '{}'::uuid[])) AS member_id
    ON CONFLICT (schedule_id, member_id) DO NOTHING;
  END LOOP;

  IF jsonb_typeof(held.equipment_units) = 'array' AND jsonb_array_length(held.equipment_units) > 0 THEN
    PERFORM public.replace_schedule_equipment_units(v_ids, held.equipment_units);
  END IF;

  DELETE FROM public.held_works WHERE id = p_id;
  RETURN v_first;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_schedule_with_equipment_units(
  p_id UUID,
  p_schedule JSONB,
  p_member_ids UUID[],
  p_equipment_units JSONB DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_type TEXT;
  v_skip_legacy BOOLEAN := FALSE;
BEGIN
  -- 更新時は先に行ロック（同時編集で機器行が食い違わないようにする）
  IF p_id IS NOT NULL THEN
    PERFORM 1 FROM public.schedules WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'schedule not found: %', p_id USING ERRCODE = 'P0002';
    END IF;
  END IF;

  v_type := COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit');
  -- 新UIが機器を明示置換する／非訪問へ変えるときは、save_schedule 内の互換列 UPDATE で
  -- 旧トリガーが「3台以上の旧形式削減拒否」を先に発火させない
  v_skip_legacy := (v_type IS DISTINCT FROM 'visit') OR (p_equipment_units IS NOT NULL);
  IF v_skip_legacy THEN
    PERFORM set_config('zaiko.replacing_equipment_units', '1', true);
  END IF;

  v_id := public.save_schedule(p_id, p_schedule, p_member_ids);

  IF v_type = 'visit' THEN
    IF p_equipment_units IS NOT NULL THEN
      -- replace 側でもスキップ設定するが、ここでは台数削減（3→1 / 5→2 等）を完了させる
      PERFORM public.replace_schedule_equipment_units(ARRAY[v_id], p_equipment_units);
    END IF;
  ELSE
    DELETE FROM public.schedule_equipment_units WHERE schedule_id = v_id;
    UPDATE public.schedules
    SET
      equipment_name = '',
      inspection_type = '',
      equipment_name_2 = '',
      inspection_type_2 = '',
      equipment2_member_ids = '{}'::uuid[]
    WHERE id = v_id;
    PERFORM set_config('zaiko.replacing_equipment_units', '0', true);
  END IF;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_schedule_emergency(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_schedule_id UUID;
  v_origin TEXT;
  v_series_id UUID;
BEGIN
  SELECT e.schedule_id, e.origin
  INTO v_schedule_id, v_origin
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  FOR UPDATE;

  IF v_schedule_id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_origin = 'standalone' THEN
    SELECT s.series_id INTO v_series_id
    FROM public.schedules AS s
    WHERE s.id = v_schedule_id
    FOR UPDATE;

    IF v_series_id IS NOT NULL THEN
      RAISE EXCEPTION
        'refusing to delete standalone base schedule that belongs to a series: %',
        v_schedule_id
        USING ERRCODE = '22023';
    END IF;

    DELETE FROM public.schedule_emergencies WHERE id = p_id;
    DELETE FROM public.schedules WHERE id = v_schedule_id AND series_id IS NULL;
  ELSE
    DELETE FROM public.schedule_emergencies WHERE id = p_id;
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  TO service_role;

REVOKE ALL ON FUNCTION public.promote_held_work(UUID, DATE[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_held_work(UUID, DATE[]) TO service_role;
REVOKE ALL ON FUNCTION public.save_schedule_with_equipment_units(UUID, JSONB, UUID[], JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_schedule_with_equipment_units(UUID, JSONB, UUID[], JSONB)
  TO service_role;
REVOKE ALL ON FUNCTION public.cancel_schedule_emergency(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_schedule_emergency(UUID) TO service_role;

DROP FUNCTION IF EXISTS public.restore_calendar_deletion(UUID);
DROP FUNCTION IF EXISTS public.logical_delete_schedules(UUID[], TEXT);
DROP TABLE IF EXISTS public.calendar_deletions;

DROP INDEX IF EXISTS public.schedule_equipment_units_live_machine_key_uidx;
DROP INDEX IF EXISTS public.schedule_equipment_units_active_index_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS schedule_equipment_units_active_index_uidx
  ON public.schedule_equipment_units (schedule_id, unit_index)
  WHERE moved_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'schedule_equipment_units_schedule_machine_key_uidx'
  ) THEN
    ALTER TABLE public.schedule_equipment_units
      ADD CONSTRAINT schedule_equipment_units_schedule_machine_key_uidx
      UNIQUE (schedule_id, machine_key);
  END IF;
END $$;

DROP INDEX IF EXISTS public.held_works_source_unit_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS held_works_source_unit_uidx
  ON public.held_works (source_schedule_id, source_machine_key)
  WHERE source_schedule_id IS NOT NULL AND source_machine_key IS NOT NULL;

ALTER TABLE public.schedule_equipment_units DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE public.held_works DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE public.held_works DROP COLUMN IF EXISTS deleted_by;
ALTER TABLE public.schedule_emergencies DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE public.schedule_emergencies DROP COLUMN IF EXISTS deleted_by;

COMMIT;

NOTIFY pgrst, 'reload schema';
