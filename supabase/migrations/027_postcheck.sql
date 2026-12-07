-- ============================================================
-- 027 適用後確認（読み取り専用）
-- ============================================================

-- entry_type に other が含まれること
SELECT c.conname, pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname = 'schedules'
  AND c.contype = 'c'
  AND (
    pg_get_constraintdef(c.oid) LIKE '%entry_type%'
    OR c.conname = 'schedules_other_title_required'
  )
ORDER BY c.conname;

-- 既存データが消えていないこと
SELECT entry_type, COUNT(*) AS cnt
FROM public.schedules
GROUP BY entry_type
ORDER BY entry_type;
