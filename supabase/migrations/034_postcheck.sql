-- 034 適用後確認
SELECT
  to_regclass('public.schedule_business_day_overrides') AS overrides_table,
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
  (SELECT COUNT(*) FROM public.schedules) AS schedule_count_unchanged_check;
