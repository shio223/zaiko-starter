-- ============================================================
-- 042 事後確認（読み取りのみ）
-- 期待:
--   CHECK の許可値に「社長」が含まれる
--   case_owner の件数内訳は precheck と同じ（この適用では行を更新しない）
--   「社長」の行は、適用前が 0 なら 0 のまま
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

SELECT
  COUNT(*)::bigint AS schedule_count,
  COUNT(*) FILTER (WHERE case_owner = '社長')::bigint AS president_owner_count,
  COUNT(*) FILTER (
    WHERE case_owner IS NOT NULL
      AND case_owner NOT IN ('衣笠', '蔵元', '深澤', '塩田', '社長')
  )::bigint AS unexpected_owner_count
FROM public.schedules;
