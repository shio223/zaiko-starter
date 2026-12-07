-- ============================================================
-- 027 適用前確認（読み取り専用）
-- ============================================================

SELECT to_regclass('public.schedules') AS schedules;

-- 現状の entry_type 制約
SELECT c.conname, pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname = 'schedules'
  AND c.contype = 'c'
  AND pg_get_constraintdef(c.oid) LIKE '%entry_type%';

-- 種別ごとの件数（既存 exam/training が残っていること）
SELECT entry_type, COUNT(*) AS cnt
FROM public.schedules
GROUP BY entry_type
ORDER BY entry_type;

-- other がまだ無いこと（適用前）
SELECT COUNT(*) AS other_count
FROM public.schedules
WHERE entry_type = 'other';
