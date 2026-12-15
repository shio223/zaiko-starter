-- ============================================================
-- 037 適用後確認（読み取りのみ）
-- ============================================================

SELECT
  to_regprocedure('public.create_standalone_emergency(jsonb, uuid[])') IS NOT NULL AS create_standalone_rpc,
  to_regprocedure('public.save_schedule_emergency(uuid, jsonb, uuid[])') IS NOT NULL AS save_rpc,
  (SELECT COUNT(*) FROM public.schedule_emergencies) AS emergency_count,
  (SELECT COUNT(*) FROM public.schedule_emergencies WHERE received_at IS NULL) AS received_null;

-- EXECUTE: service_role のみ
SELECT
  p.proname AS function_name,
  COALESCE(r.rolname, 'PUBLIC') AS grantee
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a ON true
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND p.proname IN ('create_standalone_emergency', 'save_schedule_emergency')
  AND a.privilege_type = 'EXECUTE'
ORDER BY p.proname, grantee;
