-- ============================================================
-- 041 事前確認（読み取りのみ）
-- ============================================================

SELECT
  to_regclass('public.schedules') AS schedules,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'returned_at'
  ) AS has_returned_at,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'is_factory_work'
  ) AS factory_column_already,
  (SELECT COUNT(*)::bigint FROM public.schedules) AS schedule_count,
  (SELECT COUNT(*)::bigint FROM public.schedules WHERE returned_at IS NOT NULL) AS returned_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_assignments) AS assignment_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_equipment_units) AS equipment_unit_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_emergencies) AS emergency_count;
