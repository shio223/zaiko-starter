-- ============================================================
-- 026 適用前確認（読み取り専用）
-- ============================================================

-- 016 があること
SELECT to_regclass('public.schedule_members') AS schedule_members;

-- 現状の社員マスタ
SELECT id, name, display_order, is_active
FROM public.schedule_members
ORDER BY display_order, name;

-- 追加対象4名の有無
SELECT name,
       EXISTS (
         SELECT 1 FROM public.schedule_members m WHERE m.name = t.name
       ) AS already_exists
FROM (VALUES ('衣笠'), ('蔵元'), ('深澤'), ('社長')) AS t(name);

-- 同名重複の有無（一意制約前に確認）
SELECT name, COUNT(*) AS cnt
FROM public.schedule_members
GROUP BY name
HAVING COUNT(*) > 1;

-- 件数（適用前は既存7名想定）
SELECT COUNT(*) AS member_count
FROM public.schedule_members;
