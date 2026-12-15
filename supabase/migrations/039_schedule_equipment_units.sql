-- ============================================================
-- 039: 訪問予定の機器を N 台まで持てる子テーブル【最終版】
--
-- 設計要点:
--   ・固定列（*_3, *_4…）は増やさない
--   ・1 予定 = 複数 schedule_equipment_units（unit_index は 1..N 連続）
--   ・既存の equipment_name / inspection_type / *_2 列は互換のため残す
--   ・既存 1台・2台データは backfill で完全保持
--   ・突発・帰社・連続日程・共通担当（schedule_assignments）は変更しない
--   ・member_ids 空配列 = 予定共通の schedule_assignments を使う
--   ・機器全置換は RPC 1本（検証→DELETE→INSERT→互換列同期）で原子的
--   ・本体+担当+機器は save_schedule_with_equipment_units で一括
--   ・新UIの台数削減（3→1 / 5→2 等）は save_schedule より先にトリガーをスキップし、
--     旧互換トリガーが正規の削減を誤って拒否しない
--   ・旧コードが互換列だけ更新してもトリガーで子テーブルへ同期（3台目以降は維持）
--   ・3台以上がある予定への旧形式台数削減は拒否（新UIの明示削減のみ許可）
--   ・1台目の機器名・作業内容も互換列へ双方向同期
--   ・機器置換時は schedules を FOR UPDATE し同時編集での消失を防ぐ
--   ・訪問以外の予定には機器行を残さない
--
-- 権限: service_role のみ（BFF 経由。anon/authenticated 直接不可）
-- 前提: 016 schedules / 034 dual / schedule_members / zaiko_web_update_updated_at_column
-- 戻す: supabase/rollback/039_rollback.sql
-- ※ 運用開始後のロールバックは、事前に schedule_equipment_units を退避してから行うこと
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.schedule_equipment_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id UUID NOT NULL
    REFERENCES public.schedules (id) ON DELETE CASCADE,
  -- 1 始まり・同一予定内で一意。連続性は RPC 側で検証する
  unit_index SMALLINT NOT NULL
    CHECK (unit_index >= 1 AND unit_index <= 20),
  equipment_name TEXT NOT NULL DEFAULT '',
  inspection_type TEXT NOT NULL DEFAULT '',
  -- 空配列 = 予定共通の担当者を使う
  member_ids UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT schedule_equipment_units_schedule_index_uidx
    UNIQUE (schedule_id, unit_index)
);

CREATE INDEX IF NOT EXISTS idx_schedule_equipment_units_schedule
  ON public.schedule_equipment_units (schedule_id);

COMMENT ON TABLE public.schedule_equipment_units IS
  '訪問予定の機器スロット（1台目〜N台目）。台数拡張は行追加のみ。訪問以外には作らない。';

COMMENT ON COLUMN public.schedule_equipment_units.unit_index IS
  '1始まりの連続番号。表示・保存の順序。上限20は実務上の安全弁。';

COMMENT ON COLUMN public.schedule_equipment_units.member_ids IS
  '機器別担当。空配列＝schedule_assignments（共通担当）を使う。既存割当は勝手に消さない。';

DROP TRIGGER IF EXISTS schedule_equipment_units_set_updated_at
  ON public.schedule_equipment_units;
CREATE TRIGGER schedule_equipment_units_set_updated_at
  BEFORE UPDATE ON public.schedule_equipment_units
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

ALTER TABLE public.schedule_equipment_units ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.schedule_equipment_units FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.schedule_equipment_units TO service_role;

-- ------------------------------------------------------------
-- 機器スロットの原子的全置換 + 互換列（*_2）同期
-- p_units: [{ "unit_index":1, "equipment_name":"...", "inspection_type":"...", "member_ids":["uuid",...] }, ...]
-- ------------------------------------------------------------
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
  DELETE FROM _zaiko_prev_unit_members;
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
  '機器スロット全置換と互換列同期。同一トランザクション。訪問のみ。SECURITY INVOKER・service_role のみ。';

REVOKE ALL ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_schedule_equipment_units(UUID[], JSONB)
  TO service_role;

-- ------------------------------------------------------------
-- 本体 + 共通担当 + 機器 を一括保存（途中失敗で部分保存しない）
-- ------------------------------------------------------------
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

COMMENT ON FUNCTION public.save_schedule_with_equipment_units(UUID, JSONB, UUID[], JSONB) IS
  '予定本体・共通担当・機器スロットを同一トランザクションで保存。SECURITY INVOKER・service_role のみ。';

REVOKE ALL ON FUNCTION public.save_schedule_with_equipment_units(UUID, JSONB, UUID[], JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_schedule_with_equipment_units(UUID, JSONB, UUID[], JSONB)
  TO service_role;

-- ------------------------------------------------------------
-- 旧コード互換トリガー
-- ・1台目・2台目の互換列を子テーブルへ反映
-- ・既に 3台以上ある予定を旧UIが「2台目クリア」しても削除せず拒否
-- ・台数削減は新UIの replace / save_schedule_with_equipment_units のみ許可
-- ------------------------------------------------------------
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

  -- 訪問以外へ変えた場合は機器行を消す（区分変更は意図的。旧UIの「2台目クリア」とは別）
  IF NEW.entry_type IS DISTINCT FROM 'visit' THEN
    DELETE FROM public.schedule_equipment_units WHERE schedule_id = NEW.id;
    RETURN NEW;
  END IF;

  INSERT INTO public.schedule_equipment_units (
    schedule_id, unit_index, equipment_name, inspection_type, member_ids
  ) VALUES (
    NEW.id, 1, COALESCE(NEW.equipment_name, ''), COALESCE(NEW.inspection_type, ''), '{}'::uuid[]
  )
  ON CONFLICT (schedule_id, unit_index) DO UPDATE
  SET
    equipment_name = EXCLUDED.equipment_name,
    inspection_type = EXCLUDED.inspection_type,
    updated_at = NOW();

  SELECT COALESCE(MAX(u.unit_index), 0) INTO v_max_index
  FROM public.schedule_equipment_units u
  WHERE u.schedule_id = NEW.id;

  IF btrim(COALESCE(NEW.equipment_name_2, '')) = '' THEN
    -- 旧形式の台数削減: 3台以上が既にある場合は機器情報を失わせず拒否
    IF v_max_index >= 3 THEN
      RAISE EXCEPTION
        'cannot reduce equipment units via legacy columns while 3 or more units exist; use the new schedule UI'
        USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.schedule_equipment_units
    WHERE schedule_id = NEW.id AND unit_index >= 2;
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
    ON CONFLICT (schedule_id, unit_index) DO UPDATE
    SET
      equipment_name = EXCLUDED.equipment_name,
      inspection_type = EXCLUDED.inspection_type,
      member_ids = EXCLUDED.member_ids,
      updated_at = NOW();
    -- unit_index >= 3 は触らない（3台以上の情報を旧コード更新で消さない）
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS schedules_sync_equipment_units ON public.schedules;
CREATE TRIGGER schedules_sync_equipment_units
  AFTER INSERT OR UPDATE OF
    entry_type,
    equipment_name,
    inspection_type,
    equipment_name_2,
    inspection_type_2,
    equipment2_member_ids
  ON public.schedules
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_schedule_equipment_units_from_legacy();

COMMENT ON FUNCTION public.sync_schedule_equipment_units_from_legacy() IS
  '旧UIの互換列更新を schedule_equipment_units へ同期。3台以上の旧形式削減は拒否。台数削減は新UIのみ。';

-- ----- 既存データ backfill（破壊しない・冪等） -----
INSERT INTO public.schedule_equipment_units (
  schedule_id, unit_index, equipment_name, inspection_type, member_ids
)
SELECT
  s.id,
  1,
  COALESCE(s.equipment_name, ''),
  COALESCE(s.inspection_type, ''),
  '{}'::uuid[]
FROM public.schedules s
WHERE s.entry_type = 'visit'
ON CONFLICT (schedule_id, unit_index) DO NOTHING;

INSERT INTO public.schedule_equipment_units (
  schedule_id, unit_index, equipment_name, inspection_type, member_ids
)
SELECT
  s.id,
  2,
  COALESCE(s.equipment_name_2, ''),
  COALESCE(s.inspection_type_2, ''),
  COALESCE(s.equipment2_member_ids, '{}'::uuid[])
FROM public.schedules s
WHERE s.entry_type = 'visit'
  AND btrim(COALESCE(s.equipment_name_2, '')) <> ''
ON CONFLICT (schedule_id, unit_index) DO NOTHING;

DELETE FROM public.schedule_equipment_units u
USING public.schedules s
WHERE u.schedule_id = s.id
  AND s.entry_type IS DISTINCT FROM 'visit';

COMMIT;

NOTIFY pgrst, 'reload schema';
