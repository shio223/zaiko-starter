-- ============================================================
-- 024 の巻き戻し: 休み希望・日付ごとの備考を削除し、予定の種類を 3 種類（お客様先・事務所・休み）に戻す
--
-- 削除するもの: RPC 2つ、schedule_day_off_requests、schedule_day_notes
-- 戻すもの: schedules.entry_type の許可値（visit / office / off）
-- 削除しないもの: schedules（予定）、schedule_assignments、schedule_members、016〜023 の内容
--
-- 注意:
--   ・休み希望と日付ごとの備考に入力した内容は失われる。実行前に必要ならバックアップしてください。
--   ・検定（exam）・研修（training）の予定が残っていると、制約を戻せないため、実行を止めます
--     （予定は削除しません。今日の配置・月間予定で、先にその予定を削除または種類を変更してください）。
-- ============================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.schedules WHERE entry_type IN ('exam', 'training')) THEN
    RAISE EXCEPTION '検定または研修の予定が残っているため、巻き戻しを中止しました。先にその予定を削除するか、種類を変更してください。';
  END IF;
END $$;

BEGIN;

DROP FUNCTION IF EXISTS public.save_schedule_day_note(DATE, TEXT);
DROP FUNCTION IF EXISTS public.save_day_off_requests(DATE, UUID[]);

DROP TABLE IF EXISTS public.schedule_day_notes;
DROP TABLE IF EXISTS public.schedule_day_off_requests;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint AS c
    WHERE c.conrelid = 'public.schedules'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%entry_type%'
      AND pg_get_constraintdef(c.oid) LIKE '%office%'
  LOOP
    EXECUTE format('ALTER TABLE public.schedules DROP CONSTRAINT %I', r.conname);
  END LOOP;

  ALTER TABLE public.schedules
    ADD CONSTRAINT schedules_entry_type_check
    CHECK (entry_type IN ('visit', 'office', 'off'));
END $$;

COMMENT ON COLUMN public.schedules.entry_type IS
  'visit=お客様先 / office=事務所 / off=休み';

COMMIT;

NOTIFY pgrst, 'reload schema';
