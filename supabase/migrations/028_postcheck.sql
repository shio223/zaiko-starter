-- ============================================================
-- 028 適用後確認（読み取り専用）
-- ============================================================

-- anon / authenticated に業務テーブル権限が残っていないこと（0 行が正）
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated')
  AND table_name IN (
    'products','shelves','stock_movements','inventory_counts','inventory_count_lines',
    'inventory_transactions','schedule_members','schedules','schedule_assignments',
    'schedule_emergencies','schedule_day_off_requests','schedule_day_notes','paper_scans',
    'unregistered_entries','handheld_import_logs','handheld_import_log_lines'
  )
ORDER BY grantee, table_name, privilege_type;

-- is_app_user / is_app_admin は authenticated 実行可のまま
SELECT p.proname,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('is_app_user', 'is_app_admin');
