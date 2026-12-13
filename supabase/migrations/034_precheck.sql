-- 034 適用前確認（既存データを変更しない）
SELECT
  to_regclass('public.schedules') AS schedules_table,
  to_regclass('public.schedule_business_day_overrides') AS overrides_table_before,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'equipment_name_2'
  ) AS has_equipment_name_2_before,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'case_owner'
  ) AS has_case_owner;
