-- ============================================================
-- 028 適用前確認（読み取り専用）
-- ============================================================

SELECT to_regprocedure('public.is_app_user()') AS is_app_user;

-- 020 想定: anon に業務テーブル権限がほぼ無いこと
SELECT table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'anon' AND table_schema = 'public'
ORDER BY table_name, privilege_type;

-- authenticated に残っている業務テーブル権限（028 で落とす対象）
SELECT table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'authenticated'
  AND table_schema = 'public'
  AND table_name IN (
    'products','shelves','stock_movements','inventory_counts','inventory_count_lines',
    'inventory_transactions','schedule_members','schedules','schedule_assignments',
    'schedule_emergencies','schedule_day_off_requests','schedule_day_notes','paper_scans',
    'unregistered_entries','handheld_import_logs','handheld_import_log_lines'
  )
ORDER BY table_name, privilege_type;
