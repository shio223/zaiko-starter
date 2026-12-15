-- ============================================================
-- 039 ロールバック
--
-- 【重要・運用開始後】
--   このロールバックを実行すると schedule_equipment_units が消えるため、
--   3台目以降の機器・機器別担当者情報は失われる。
--   互換列（equipment_name / *_2）だけが残る。
--   そのため運用開始後は、実行前に必ず JSON/CSV 等で
--   schedule_equipment_units 全件を退避すること（必須）。
--
-- 退避例（SQL Editor・読み取りのみ）:
--   COPY (
--     SELECT * FROM public.schedule_equipment_units ORDER BY schedule_id, unit_index
--   ) TO STDOUT WITH CSV HEADER;
--
-- schedules の既存列と予定本体・共通担当・突発は残す。
-- ============================================================

BEGIN;

DROP TRIGGER IF EXISTS schedules_sync_equipment_units ON public.schedules;
DROP FUNCTION IF EXISTS public.sync_schedule_equipment_units_from_legacy();

DROP TRIGGER IF EXISTS schedule_equipment_units_set_updated_at
  ON public.schedule_equipment_units;

DROP FUNCTION IF EXISTS public.save_schedule_with_equipment_units(UUID, JSONB, UUID[], JSONB);
DROP FUNCTION IF EXISTS public.replace_schedule_equipment_units(UUID[], JSONB);

DROP TABLE IF EXISTS public.schedule_equipment_units;

COMMIT;

NOTIFY pgrst, 'reload schema';
