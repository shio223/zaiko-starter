-- ============================================================
-- 040: 機器置換 RPC の WHERE なし DELETE を修正
--
-- 原因:
--   仮予定を外して保存すると save_schedule_with_equipment_units が
--   replace_schedule_equipment_units を呼ぶ。その中の
--   DELETE FROM _zaiko_prev_unit_members;
--   は WHERE が無く、本番の pg_safeupdate が
--   「DELETE requires a WHERE clause」で拒否する。
--
-- このファイルは関数の置換だけを行う。
--   ・039 の再実行はしない
--   ・テーブル・既存予定・機器・担当・帰社は変更しない
--   ・safeupdate / pg_safeupdate は無効化しない
--
-- 戻す: supabase/rollback/040_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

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

  -- 同一予定の同時編集で機器が消えないよう行ロック
  PERFORM 1
  FROM public.schedules s
  WHERE s.id = ANY (p_schedule_ids)
  FOR UPDATE;

  -- 既存の機器別担当（無効・事務所勤務の「既存維持」判定用）。共通担当は触らない。
  CREATE TEMP TABLE IF NOT EXISTS _zaiko_prev_unit_members (
    schedule_id UUID NOT NULL,
    unit_index INTEGER NOT NULL,
    member_ids UUID[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (schedule_id, unit_index)
  ) ON COMMIT DROP;
  -- pg_safeupdate は WHERE のない DELETE を拒否する（DELETE requires a WHERE clause）。
  -- 一時表の作り直しではなく、主キーが NOT NULL の行だけを消してセッション内の再利用に備える。
  DELETE FROM _zaiko_prev_unit_members WHERE schedule_id IS NOT NULL;
  INSERT INTO _zaiko_prev_unit_members (schedule_id, unit_index, member_ids)
  SELECT u.schedule_id, u.unit_index, COALESCE(u.member_ids, '{}'::uuid[])
  FROM public.schedule_equipment_units u
  WHERE u.schedule_id = ANY (p_schedule_ids);

  -- 先に検証（失敗しても DELETE しない）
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

  -- 担当者: 存在必須。無効・事務所勤務は「その機器スロットの既存割当」のみ許可（新規禁止）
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

  -- RPC 内の schedules 更新で互換同期トリガーを飛ばす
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

      INSERT INTO public.schedule_equipment_units (
        schedule_id, unit_index, equipment_name, inspection_type, member_ids
      ) VALUES (
        v_id, v_index, v_name, v_insp, COALESCE(v_members, '{}'::uuid[])
      );
    END LOOP;
  END LOOP;

  IF NOT (2 = ANY (v_seen)) THEN
    v_name2 := '';
    v_insp2 := '';
    v_mem2 := '{}';
  END IF;

  -- 1台目・2台目とも互換列へ確実に同期（新UIの明示的な台数削減もここで反映）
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
  '機器スロット全置換と互換列同期。一時表の削除は WHERE 付き。SECURITY INVOKER・service_role のみ。';

REVOKE ALL ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  TO service_role;

DO $$
DECLARE
  src text;
BEGIN
  SELECT p.prosrc INTO src
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'replace_schedule_equipment_units';
  IF src IS NULL THEN
    RAISE EXCEPTION 'replace_schedule_equipment_units missing after 040';
  END IF;
  IF position('DELETE FROM _zaiko_prev_unit_members;' IN src) > 0 THEN
    RAISE EXCEPTION 'DELETE without WHERE remains in replace_schedule_equipment_units';
  END IF;
  IF position('DELETE FROM _zaiko_prev_unit_members WHERE schedule_id IS NOT NULL' IN src) = 0 THEN
    RAISE EXCEPTION 'WHERE guard missing in replace_schedule_equipment_units';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
