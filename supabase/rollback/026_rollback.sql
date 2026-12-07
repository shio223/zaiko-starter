-- ============================================================
-- 026 ロールバック
--
-- 削除するもの:
--   uq_schedule_members_name
--   「衣笠」「蔵元」「深澤」「社長」（他テーブルから参照されていない場合のみ）
--
-- 削除しないもの:
--   既存の予定・担当者・休み希望・突発対応、016〜025 の内容
--   管理者権限・端末認証まわり
-- ============================================================

BEGIN;

DROP INDEX IF EXISTS public.uq_schedule_members_name;

-- 参照がある行は残す（予定・割り当てを壊さない）
DELETE FROM public.schedule_members m
WHERE m.name IN ('衣笠', '蔵元', '深澤', '社長')
  AND NOT EXISTS (
    SELECT 1 FROM public.schedule_assignments a WHERE a.member_id = m.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.schedule_day_off_requests d
    WHERE d.member_id = m.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.schedule_emergency_assignments e
    WHERE e.member_id = m.id
  );

COMMIT;
