-- ============================================================
-- 042 事前確認（読み取りのみ）
-- 期待:
--   schedules_case_owner_check があり、許可値は 衣笠 / 蔵元 / 深澤 / 塩田
--   case_owner が「社長」の行は 0
--   突発の作成・保存関数がある
-- このファイルはデータを変更しない。
-- ============================================================

SELECT
  con.conname,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint AS con
JOIN pg_class AS rel ON rel.oid = con.conrelid
JOIN pg_namespace AS nsp ON nsp.oid = rel.relnamespace
WHERE nsp.nspname = 'public'
  AND rel.relname = 'schedules'
  AND con.conname = 'schedules_case_owner_check';

SELECT
  case_owner,
  COUNT(*)::bigint AS rows
FROM public.schedules
GROUP BY case_owner
ORDER BY case_owner NULLS FIRST;

SELECT COUNT(*)::bigint AS schedule_count
FROM public.schedules;

SELECT
  to_regprocedure('public.create_standalone_emergency(jsonb, uuid[])') IS NOT NULL
    AS has_create_standalone_emergency,
  to_regprocedure('public.save_schedule_emergency(uuid, jsonb, uuid[])') IS NOT NULL
    AS has_save_schedule_emergency;
