-- 034 適用後確認（読み取り専用。在庫・既存予定データは変更しない）

-- 1) 表・列の存在
SELECT
  to_regclass('public.schedule_business_day_overrides') AS overrides_table,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'equipment_name_2'
  ) AS has_equipment_name_2,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'inspection_type_2'
  ) AS has_inspection_type_2,
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'schedules'
      AND column_name = 'equipment2_member_ids'
  ) AS has_equipment2_member_ids,
  (SELECT COUNT(*) FROM public.schedules) AS schedule_count_unchanged_check;

-- 2) RLS が有効であること
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'schedule_business_day_overrides';
-- 期待: rls_enabled = true

-- 3) anon / authenticated に直接権限が残っていないこと（0 行が正）
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'schedule_business_day_overrides'
  AND grantee IN ('anon', 'authenticated', 'PUBLIC')
ORDER BY grantee, privilege_type;

-- 4) service_role はアクセス可能であること
SELECT
  has_table_privilege('service_role', 'public.schedule_business_day_overrides', 'SELECT') AS service_select,
  has_table_privilege('service_role', 'public.schedule_business_day_overrides', 'INSERT') AS service_insert,
  has_table_privilege('service_role', 'public.schedule_business_day_overrides', 'UPDATE') AS service_update,
  has_table_privilege('service_role', 'public.schedule_business_day_overrides', 'DELETE') AS service_delete;
-- 期待: すべて true

-- 5) anon / authenticated は SELECT も不可であること
SELECT
  has_table_privilege('anon', 'public.schedule_business_day_overrides', 'SELECT') AS anon_select,
  has_table_privilege('authenticated', 'public.schedule_business_day_overrides', 'SELECT') AS authenticated_select;
-- 期待: どちらも false
