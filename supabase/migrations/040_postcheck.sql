-- ============================================================
-- 040 事後確認（読み取りのみ）
-- WHERE 付き DELETE になったこと。件数は precheck と比較する。
-- ============================================================

SELECT
  EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'replace_schedule_equipment_units'
      AND position('DELETE FROM _zaiko_prev_unit_members WHERE schedule_id IS NOT NULL' IN p.prosrc) > 0
      AND position('DELETE FROM _zaiko_prev_unit_members;' IN p.prosrc) = 0
  ) AS where_guard_present,
  has_function_privilege(
    'service_role',
    'public.replace_schedule_equipment_units(uuid[], jsonb)',
    'execute'
  ) AS service_role_can_execute,
  has_function_privilege(
    'anon',
    'public.replace_schedule_equipment_units(uuid[], jsonb)',
    'execute'
  ) AS anon_can_execute,
  (SELECT COUNT(*)::bigint FROM public.schedules) AS schedule_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_assignments) AS assignment_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_equipment_units) AS equipment_unit_count,
  (SELECT COUNT(*)::bigint FROM public.schedules WHERE returned_at IS NOT NULL) AS returned_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_emergencies) AS emergency_count;
