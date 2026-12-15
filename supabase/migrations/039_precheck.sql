-- ============================================================
-- 039 事前確認（読み取りのみ）
-- 1日N台機器の子テーブル導入前チェック
-- ============================================================

SELECT
  to_regclass('public.schedules') AS schedules,
  to_regclass('public.schedule_equipment_units') AS equipment_units_already,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'equipment_name_2'
  ) AS has_equipment_name_2,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'inspection_type_2'
  ) AS has_inspection_type_2,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'equipment2_member_ids'
  ) AS has_equipment2_member_ids,
  (
    SELECT COUNT(*)::bigint
    FROM public.schedules
    WHERE entry_type = 'visit'
  ) AS visit_schedule_count,
  (
    SELECT COUNT(*)::bigint
    FROM public.schedules
    WHERE entry_type = 'visit'
      AND btrim(COALESCE(equipment_name_2, '')) <> ''
  ) AS dual_visit_count;
