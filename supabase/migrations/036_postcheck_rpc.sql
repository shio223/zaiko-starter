-- ============================================================
-- 036 残りの postcheck（読み取りのみ）
-- 制約・トリガー・RPC 存在・EXECUTE 権限を 1 回で確認
--
-- 期待:
--   has_origin_check / has_status_check / has_status_trigger = true
--   start_rpc / create_standalone_rpc / begin_rpc / unbegin_rpc /
--     save_rpc / returned_rpc / cancel_rpc / assert_members_rpc /
--     sync_standalone_rpc = true
--   grant 一覧は service_role のみ（anon / authenticated / PUBLIC が無い）
-- ============================================================

-- A) 制約・トリガー・RPC 存在（1 SELECT）
SELECT
  EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'schedule_emergencies_origin_check'
  ) AS has_origin_check,
  EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'schedule_emergencies_status_check'
  ) AS has_status_check,
  EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'schedule_emergencies_status_returned_check'
  ) AS has_status_returned_check,
  EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_schedule_emergencies_sync_status'
  ) AS has_status_trigger,
  to_regprocedure('public.start_schedule_emergency(uuid)') IS NOT NULL AS start_rpc,
  to_regprocedure('public.create_standalone_emergency(jsonb, uuid[])') IS NOT NULL AS create_standalone_rpc,
  to_regprocedure('public.begin_schedule_emergency(uuid, uuid[])') IS NOT NULL AS begin_rpc,
  to_regprocedure('public.unbegin_schedule_emergency(uuid)') IS NOT NULL AS unbegin_rpc,
  to_regprocedure('public.save_schedule_emergency(uuid, jsonb, uuid[])') IS NOT NULL AS save_rpc,
  to_regprocedure('public.set_schedule_emergency_returned(uuid, boolean)') IS NOT NULL AS returned_rpc,
  to_regprocedure('public.cancel_schedule_emergency(uuid)') IS NOT NULL AS cancel_rpc,
  to_regprocedure('public.assert_valid_field_member_ids(uuid[])') IS NOT NULL AS assert_members_rpc,
  to_regprocedure('public.sync_standalone_schedule_from_emergency(uuid)') IS NOT NULL AS sync_standalone_rpc;

-- B) EXECUTE 権限（service_role のみであること）
SELECT
  p.proname AS function_name,
  COALESCE(r.rolname, 'PUBLIC') AS grantee
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a ON true
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND p.proname IN (
    'assert_valid_field_member_ids',
    'sync_standalone_schedule_from_emergency',
    'start_schedule_emergency',
    'create_standalone_emergency',
    'begin_schedule_emergency',
    'unbegin_schedule_emergency',
    'save_schedule_emergency',
    'set_schedule_emergency_returned',
    'cancel_schedule_emergency'
  )
  AND a.privilege_type = 'EXECUTE'
ORDER BY p.proname, grantee;
