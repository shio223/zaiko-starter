-- ============================================================
-- 040 事前確認（読み取りのみ）
-- WHERE なし DELETE の有無と、予定・機器・担当・帰社の件数
-- ============================================================

SELECT
  to_regprocedure('public.replace_schedule_equipment_units(uuid[], jsonb)') IS NOT NULL
    AS replace_fn,
  to_regprocedure('public.save_schedule_with_equipment_units(uuid, jsonb, uuid[], jsonb)') IS NOT NULL
    AS save_with_units_fn,
  EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'replace_schedule_equipment_units'
      AND position('DELETE FROM _zaiko_prev_unit_members;' IN p.prosrc) > 0
      AND position('DELETE FROM _zaiko_prev_unit_members WHERE' IN p.prosrc) = 0
  ) AS unsafe_delete_present,
  (SELECT COUNT(*)::bigint FROM public.schedules) AS schedule_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_assignments) AS assignment_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_equipment_units) AS equipment_unit_count,
  (SELECT COUNT(*)::bigint FROM public.schedules WHERE returned_at IS NOT NULL) AS returned_count,
  (SELECT COUNT(*)::bigint FROM public.schedule_emergencies) AS emergency_count;
