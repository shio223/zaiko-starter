-- ============================================================
-- 041 事後確認（読み取りのみ）
-- 件数は precheck と同じであること。工場作業かつ帰社は 0 件。
-- ============================================================

SELECT
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'is_factory_work'
  ) AS factory_column,
  EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'schedules_factory_work_excludes_returned'
  ) AS factory_excludes_returned,
  EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'schedules_enforce_factory_work'
      AND NOT tgisinternal
  ) AS factory_trigger,
  (SELECT COUNT(*)::bigint FROM public.schedules) AS schedule_count,
  (SELECT COUNT(*)::bigint FROM public.schedules WHERE returned_at IS NOT NULL) AS returned_count,
  (SELECT COUNT(*)::bigint FROM public.schedules WHERE is_factory_work) AS factory_count,
  (
    SELECT COUNT(*)::bigint
    FROM public.schedules
    WHERE is_factory_work AND returned_at IS NOT NULL
  ) AS factory_and_returned_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_assignments) AS assignment_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_equipment_units) AS equipment_unit_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_emergencies) AS emergency_count;
