-- ============================================================
-- 023 の巻き戻し: 突発対応（schedule_emergencies など）を削除する
--
-- 削除するもの: 突発対応の RPC 4つ、schedule_emergency_assignments、schedule_emergencies
-- 削除しないもの: schedules（元の予定）、schedule_assignments、schedule_members、016〜022 の内容
--
-- 注意: 突発対応として入力した内容（出頭先・担当者・帰社日時など）は失われる。
--       元の予定は残る。実行前に必要ならバックアップしてください。
-- ============================================================

BEGIN;

DROP FUNCTION IF EXISTS public.cancel_schedule_emergency(UUID);
DROP FUNCTION IF EXISTS public.set_schedule_emergency_returned(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.save_schedule_emergency(UUID, JSONB, UUID[]);
DROP FUNCTION IF EXISTS public.start_schedule_emergency(UUID);

DROP TABLE IF EXISTS public.schedule_emergency_assignments;
DROP TABLE IF EXISTS public.schedule_emergencies;

COMMIT;

NOTIFY pgrst, 'reload schema';
