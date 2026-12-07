-- ============================================================
-- 026 適用後確認（読み取り専用）
-- ============================================================

-- 追加対象4名がいること
SELECT name, display_order, is_active
FROM public.schedule_members
WHERE name IN ('衣笠', '蔵元', '深澤', '社長')
ORDER BY display_order, name;

-- 一意インデックスがあること
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'schedule_members'
  AND indexname = 'uq_schedule_members_name';

-- 件数（既存7 + 追加4 = 11 想定）
SELECT COUNT(*) AS member_count,
       COUNT(*) FILTER (WHERE is_active) AS active_count
FROM public.schedule_members;

-- 全社員マスタ（選択候補の想定一覧）
SELECT name, display_order, is_active
FROM public.schedule_members
ORDER BY display_order, name;
