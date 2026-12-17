-- 保留工事、売上完、残。
-- 既存の予定・仮フラグは更新しない。売上完と残の初期値は false。
-- 043 は再適用しない。このファイルは未適用の新規マイグレーション。

BEGIN;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS is_remaining BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS sales_completed BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.schedules.is_remaining IS
  '残スタンプ。仮（is_tentative）とは独立。両方同時に true になり得る。';

COMMENT ON COLUMN public.schedules.sales_completed IS
  '売上完の表示。連続日程は同じ series_id の行で揃える。請求書や会計処理はしない。';

CREATE TABLE IF NOT EXISTS public.held_works (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_name TEXT NOT NULL DEFAULT '',
  site_name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  red_note TEXT NOT NULL DEFAULT '',
  case_owner TEXT,
  is_tentative BOOLEAN NOT NULL DEFAULT FALSE,
  is_remaining BOOLEAN NOT NULL DEFAULT FALSE,
  member_ids UUID[] NOT NULL DEFAULT '{}',
  equipment_units JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT held_works_needs_place CHECK (
    btrim(customer_name) <> '' OR btrim(site_name) <> ''
  ),
  CONSTRAINT held_works_case_owner_check CHECK (
    case_owner IS NULL
    OR case_owner IN ('衣笠', '蔵元', '深澤', '塩田', '社長')
  )
);

COMMENT ON TABLE public.held_works IS
  '日程未確定の工事。カレンダー（schedules）には入れない。日程確定の成功時だけ削除する。';

DROP TRIGGER IF EXISTS held_works_set_updated_at ON public.held_works;
CREATE TRIGGER held_works_set_updated_at
  BEFORE UPDATE ON public.held_works
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

ALTER TABLE public.held_works ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.held_works FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.held_works TO service_role;

-- 保留からカレンダーへの移動。成功するまで保留行は残る。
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
  END LOOP;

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
      source_type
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
      'manual'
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

REVOKE ALL ON FUNCTION public.promote_held_work(UUID, DATE[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_held_work(UUID, DATE[]) TO service_role;

COMMIT;
