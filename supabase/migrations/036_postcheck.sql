-- ============================================================
-- 036 適用後確認（読み取りのみ）
-- ============================================================

SELECT
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'origin'
  ) AS has_origin,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'started_at'
  ) AS has_started_at,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'status'
  ) AS has_status,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'received_at'
  ) AS has_received_at,
  EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'schedule_emergencies_origin_check'
  ) AS has_origin_check,
  EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'schedule_emergencies_status_check'
  ) AS has_status_check,
  EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_schedule_emergencies_sync_status'
  ) AS has_status_trigger;

SELECT
  to_regprocedure('public.start_schedule_emergency(uuid)') IS NOT NULL AS start_rpc,
  to_regprocedure('public.create_standalone_emergency(jsonb, uuid[])') IS NOT NULL AS create_standalone_rpc,
  to_regprocedure('public.begin_schedule_emergency(uuid, uuid[])') IS NOT NULL AS begin_rpc,
  to_regprocedure('public.unbegin_schedule_emergency(uuid)') IS NOT NULL AS unbegin_rpc,
  to_regprocedure('public.cancel_schedule_emergency(uuid)') IS NOT NULL AS cancel_rpc,
  to_regprocedure('public.assert_valid_field_member_ids(uuid[])') IS NOT NULL AS assert_members_rpc;

-- 期待:
--   origin はすべて unknown
--   started_at はすべて NULL（偽の開始時刻なし）
--   received_at はすべて NOT NULL（既存は created_at 由来）
--   未帰社 → status=in_progress / 帰社済 → status=returned
--   status=not_started は 0（既存は当時対応中扱い）
--   total = 適用直前バックアップの件数（現状 3）
SELECT
  COUNT(*) AS total,
  COUNT(*) FILTER (WHERE origin = 'unknown') AS origin_unknown,
  COUNT(*) FILTER (WHERE origin <> 'unknown') AS origin_not_unknown,
  COUNT(*) FILTER (WHERE started_at IS NULL) AS started_null,
  COUNT(*) FILTER (WHERE started_at IS NOT NULL) AS started_set,
  COUNT(*) FILTER (WHERE received_at IS NULL) AS received_null,
  COUNT(*) FILTER (WHERE received_at IS NOT NULL) AS received_set,
  COUNT(*) FILTER (WHERE status = 'not_started') AS status_not_started,
  COUNT(*) FILTER (WHERE status = 'in_progress') AS status_in_progress,
  COUNT(*) FILTER (WHERE status = 'returned') AS status_returned,
  COUNT(*) FILTER (
    WHERE (returned_at IS NOT NULL) <> (status = 'returned')
  ) AS status_returned_mismatch,
  COUNT(*) FILTER (
    WHERE returned_at IS NOT NULL AND started_at IS NOT NULL AND started_at > returned_at
  ) AS invalid_order
FROM public.schedule_emergencies;

-- RPC の EXECUTE 権限: service_role のみであること（PUBLIC/anon/authenticated が無いこと）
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
