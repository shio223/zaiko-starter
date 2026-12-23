-- ============================================================
-- 054: サービス実績と機器の永続キー
--
-- 追加のみ。039 / 040 の再適用はしない。
--   ・schedule_equipment_units.machine_key を追加し、既存行へ採番する
--   ・replace_schedule_equipment_units は machine_key を維持する
--     （機器名だけでは既存行へ結ばない。キーが無い旧呼び出しだけ unit_index で維持）
--   ・service_records / service_record_sync_jobs を追加する
--   ・予定削除でも実績行は残す（schedule_id に CASCADE しない）
--
-- 権限: service_role のみ。anon / authenticated は直接不可。
-- 戻す: supabase/rollback/054_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.schedule_equipment_units
  ADD COLUMN IF NOT EXISTS machine_key UUID;

UPDATE public.schedule_equipment_units
SET machine_key = gen_random_uuid()
WHERE machine_key IS NULL;

ALTER TABLE public.schedule_equipment_units
  ALTER COLUMN machine_key SET DEFAULT gen_random_uuid();

ALTER TABLE public.schedule_equipment_units
  ALTER COLUMN machine_key SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'schedule_equipment_units_schedule_machine_key_uidx'
  ) THEN
    ALTER TABLE public.schedule_equipment_units
      ADD CONSTRAINT schedule_equipment_units_schedule_machine_key_uidx
      UNIQUE (schedule_id, machine_key);
  END IF;
END $$;

COMMENT ON COLUMN public.schedule_equipment_units.machine_key IS
  '予定内の機械を永続識別するキー。順番変更でも維持する。機器名だけでは採番し直さない。';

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
  WHERE u.schedule_id = ANY (p_schedule_ids);

  CREATE TEMP TABLE IF NOT EXISTS _zaiko_prev_unit_keys (
    schedule_id UUID NOT NULL,
    unit_index INTEGER NOT NULL,
    machine_key UUID NOT NULL,
    PRIMARY KEY (schedule_id, unit_index)
  ) ON COMMIT DROP;
  DELETE FROM _zaiko_prev_unit_keys WHERE schedule_id IS NOT NULL;
  INSERT INTO _zaiko_prev_unit_keys (schedule_id, unit_index, machine_key)
  SELECT u.schedule_id, u.unit_index, u.machine_key
  FROM public.schedule_equipment_units u
  WHERE u.schedule_id = ANY (p_schedule_ids);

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
    WHERE schedule_id = v_id;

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
          -- 別予定のキーや未知のキーは、この予定の既存機械へ結ばない
          v_key := NULL;
        END IF;
      ELSIF NOT v_any_key THEN
        -- キーを一つも送らない旧呼び出しだけ、同じ台番号の既存キーを維持する
        SELECT pk.machine_key INTO v_existing_key
        FROM _zaiko_prev_unit_keys pk
        WHERE pk.schedule_id = v_id AND pk.unit_index = v_index;
        IF FOUND THEN
          v_key := v_existing_key;
        END IF;
      END IF;

      INSERT INTO public.schedule_equipment_units (
        schedule_id, unit_index, equipment_name, inspection_type, member_ids, machine_key
      ) VALUES (
        v_id,
        v_index,
        v_name,
        v_insp,
        COALESCE(v_members, '{}'::uuid[]),
        COALESCE(v_key, gen_random_uuid())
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
  '機器スロット置換。machine_key を維持し、機器名だけでは既存行へ結ばない。SECURITY INVOKER・service_role のみ。';

REVOKE ALL ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  TO service_role;

CREATE TABLE IF NOT EXISTS public.service_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_kind TEXT NOT NULL
    CHECK (source_kind IN ('visit', 'emergency', 'manual', 'import')),
  schedule_id UUID,
  machine_key UUID,
  emergency_id UUID,
  work_date DATE NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  site_name TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  equipment_name TEXT NOT NULL DEFAULT '',
  machine_number TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  category_manual BOOLEAN NOT NULL DEFAULT FALSE,
  work_content TEXT NOT NULL DEFAULT '',
  work_hours TEXT NOT NULL DEFAULT '',
  customer_contact TEXT NOT NULL DEFAULT '',
  workers TEXT NOT NULL DEFAULT '',
  report_status TEXT NOT NULL DEFAULT '',
  spass_status TEXT NOT NULL DEFAULT '',
  slip_number TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  unit_index SMALLINT NOT NULL DEFAULT 1,
  record_status TEXT NOT NULL DEFAULT 'active'
    CHECK (record_status IN ('active', 'hidden', 'deleted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT service_records_category_check CHECK (
    category IN ('', '整備', '突発', '試運転', 'クレーム', '巡回', '突発（S）', '納品', 'その他')
  ),
  CONSTRAINT service_records_report_check CHECK (
    report_status IN ('', '用紙/当日渡し', 'データ/メール', 'データ/郵送', 'データ/FAX', '無（不要）', '－', '未送付')
  ),
  CONSTRAINT service_records_spass_check CHECK (
    spass_status IN ('', '登録', '確定', '未登録', '不要', '－')
  ),
  CONSTRAINT service_records_visit_identity CHECK (
    source_kind <> 'visit' OR (schedule_id IS NOT NULL AND machine_key IS NOT NULL)
  ),
  CONSTRAINT service_records_emergency_identity CHECK (
    source_kind <> 'emergency' OR emergency_id IS NOT NULL
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS service_records_visit_uidx
  ON public.service_records (schedule_id, machine_key)
  WHERE source_kind = 'visit';

CREATE UNIQUE INDEX IF NOT EXISTS service_records_emergency_uidx
  ON public.service_records (emergency_id)
  WHERE source_kind = 'emergency';

CREATE INDEX IF NOT EXISTS idx_service_records_work_date
  ON public.service_records (work_date, record_status);

CREATE INDEX IF NOT EXISTS idx_service_records_schedule
  ON public.service_records (schedule_id);

COMMENT ON TABLE public.service_records IS
  'サービス実績。機械1台につき1行。予定削除後も識別子と手入力を残す。';

DROP TRIGGER IF EXISTS service_records_set_updated_at ON public.service_records;
CREATE TRIGGER service_records_set_updated_at
  BEFORE UPDATE ON public.service_records
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

ALTER TABLE public.service_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.service_records FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.service_records TO service_role;

CREATE TABLE IF NOT EXISTS public.service_record_sync_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_kind TEXT NOT NULL
    CHECK (target_kind IN ('schedule', 'emergency', 'schedule_gone', 'emergency_gone')),
  target_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_service_record_sync_jobs_pending
  ON public.service_record_sync_jobs (status, created_at)
  WHERE status IN ('pending', 'failed');

COMMENT ON TABLE public.service_record_sync_jobs IS
  'サービス実績同期の再実行待ち。予定内容の写しは持たず、実行時に最新の予定を読む。';

DROP TRIGGER IF EXISTS service_record_sync_jobs_set_updated_at ON public.service_record_sync_jobs;
CREATE TRIGGER service_record_sync_jobs_set_updated_at
  BEFORE UPDATE ON public.service_record_sync_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

ALTER TABLE public.service_record_sync_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.service_record_sync_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.service_record_sync_jobs TO service_role;

DO $$
DECLARE
  src text;
  missing integer;
BEGIN
  SELECT COUNT(*)::INTEGER INTO missing
  FROM public.schedule_equipment_units
  WHERE machine_key IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'machine_key backfill incomplete';
  END IF;

  SELECT p.prosrc INTO src
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'replace_schedule_equipment_units';
  IF src IS NULL OR position('machine_key' IN src) = 0 THEN
    RAISE EXCEPTION 'replace_schedule_equipment_units does not preserve machine_key';
  END IF;
  IF position('DELETE FROM _zaiko_prev_unit_members WHERE schedule_id IS NOT NULL' IN src) = 0 THEN
    RAISE EXCEPTION 'WHERE guard missing in replace_schedule_equipment_units';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
