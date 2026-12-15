-- ============================================================
-- 039 事後確認（読み取りのみ）【最終版】
-- ============================================================

SELECT
  to_regclass('public.schedule_equipment_units') AS schedule_equipment_units,
  to_regprocedure(
    'public.replace_schedule_equipment_units(uuid[], jsonb)'
  ) IS NOT NULL AS replace_schedule_equipment_units_rpc,
  to_regprocedure(
    'public.save_schedule_with_equipment_units(uuid, jsonb, uuid[], jsonb)'
  ) IS NOT NULL AS save_schedule_with_equipment_units_rpc,
  to_regprocedure(
    'public.sync_schedule_equipment_units_from_legacy()'
  ) IS NOT NULL AS sync_from_legacy_fn;

SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'schedule_equipment_units'
ORDER BY ordinal_position;

SELECT c.relname AS table_name, c.relrowsecurity AS rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'schedule_equipment_units';

SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'schedule_equipment_units'
  AND grantee IN ('anon', 'authenticated', 'service_role')
ORDER BY grantee, privilege_type;

SELECT
  p.proname AS function_name,
  COALESCE(r.rolname, 'PUBLIC') AS grantee
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a ON true
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND p.proname IN (
    'replace_schedule_equipment_units',
    'save_schedule_with_equipment_units'
  )
  AND a.privilege_type = 'EXECUTE'
ORDER BY p.proname, grantee;

-- visit 件数と unit 件数の整合
SELECT
  (SELECT COUNT(*)::bigint FROM public.schedules WHERE entry_type = 'visit') AS visit_count,
  (
    SELECT COUNT(*)::bigint
    FROM public.schedule_equipment_units u
    WHERE u.unit_index = 1
  ) AS unit1_count,
  (
    SELECT COUNT(*)::bigint
    FROM public.schedules s
    WHERE s.entry_type = 'visit'
      AND btrim(COALESCE(s.equipment_name_2, '')) <> ''
  ) AS dual_column_count,
  (
    SELECT COUNT(*)::bigint
    FROM public.schedule_equipment_units u
    WHERE u.unit_index = 2
  ) AS unit2_count,
  (
    SELECT COALESCE(MAX(unit_index), 0)::int
    FROM public.schedule_equipment_units
  ) AS max_unit_index,
  (
    SELECT COUNT(*)::bigint
    FROM public.schedule_equipment_units u
    JOIN public.schedules s ON s.id = u.schedule_id
    WHERE s.entry_type IS DISTINCT FROM 'visit'
  ) AS non_visit_unit_rows;

-- 1台目: 機器名・作業内容が互換列と一致（0 が望ましい）
SELECT COUNT(*)::bigint AS unit1_name_mismatch
FROM public.schedules s
JOIN public.schedule_equipment_units u
  ON u.schedule_id = s.id AND u.unit_index = 1
WHERE s.entry_type = 'visit'
  AND btrim(COALESCE(s.equipment_name, '')) <> btrim(COALESCE(u.equipment_name, ''));

SELECT COUNT(*)::bigint AS unit1_inspection_mismatch
FROM public.schedules s
JOIN public.schedule_equipment_units u
  ON u.schedule_id = s.id AND u.unit_index = 1
WHERE s.entry_type = 'visit'
  AND btrim(COALESCE(s.inspection_type, '')) <> btrim(COALESCE(u.inspection_type, ''));

-- 2台目: 機器名・作業内容・担当者が互換列と一致（0 が望ましい）
SELECT COUNT(*)::bigint AS unit2_name_mismatch
FROM public.schedules s
JOIN public.schedule_equipment_units u
  ON u.schedule_id = s.id AND u.unit_index = 2
WHERE s.entry_type = 'visit'
  AND btrim(COALESCE(s.equipment_name_2, '')) <> btrim(COALESCE(u.equipment_name, ''));

SELECT COUNT(*)::bigint AS unit2_inspection_mismatch
FROM public.schedules s
JOIN public.schedule_equipment_units u
  ON u.schedule_id = s.id AND u.unit_index = 2
WHERE s.entry_type = 'visit'
  AND btrim(COALESCE(s.inspection_type_2, '')) <> btrim(COALESCE(u.inspection_type, ''));

SELECT COUNT(*)::bigint AS unit2_members_mismatch
FROM public.schedules s
JOIN public.schedule_equipment_units u
  ON u.schedule_id = s.id AND u.unit_index = 2
WHERE s.entry_type = 'visit'
  AND COALESCE(s.equipment2_member_ids, '{}'::uuid[])
      IS DISTINCT FROM COALESCE(u.member_ids, '{}'::uuid[]);

-- unit_index の欠番（同一予定内で 1..N 連続でない件数。0 が望ましい）
-- 一意制約下では min=1 かつ count=max なら 1..N 連続
SELECT COUNT(*)::bigint AS non_consecutive_schedules
FROM (
  SELECT schedule_id
  FROM public.schedule_equipment_units
  GROUP BY schedule_id
  HAVING MIN(unit_index) <> 1
      OR COUNT(*)::int <> MAX(unit_index)
) t;
