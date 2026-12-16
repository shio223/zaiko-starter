-- ============================================================
-- 041: 訪問予定の「工場作業」（日付ごと・帰社と排他）
--
-- ・is_factory_work を追加するだけ。既存の予定・機器・担当・帰社・突発は変更しない
-- ・既存行は false（工場作業ではない）
-- ・帰社時刻がある行は工場作業にならない（CHECK + BEFORE トリガー）
-- ・日付を変えた行、訪問以外へ変えた行は工場作業を外す
-- ・突発テーブルは触らない
-- ・safeupdate は無効化しない
--
-- 戻す: supabase/rollback/041_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS is_factory_work BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.schedules.is_factory_work IS
  'その日の訪問予定が工場作業か。時刻は持たない。帰社（returned_at）とは同時に成立しない。';

ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_factory_work_excludes_returned;

ALTER TABLE public.schedules
  ADD CONSTRAINT schedules_factory_work_excludes_returned
  CHECK (NOT is_factory_work OR returned_at IS NULL);

CREATE OR REPLACE FUNCTION public.schedules_enforce_factory_work()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.entry_type IS DISTINCT FROM 'visit' THEN
    NEW.is_factory_work := FALSE;
  ELSIF NEW.returned_at IS NOT NULL THEN
    NEW.is_factory_work := FALSE;
  ELSIF TG_OP = 'UPDATE' AND NEW.schedule_date IS DISTINCT FROM OLD.schedule_date THEN
    NEW.is_factory_work := FALSE;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS schedules_enforce_factory_work ON public.schedules;
CREATE TRIGGER schedules_enforce_factory_work
  BEFORE INSERT OR UPDATE ON public.schedules
  FOR EACH ROW
  EXECUTE FUNCTION public.schedules_enforce_factory_work();

COMMENT ON FUNCTION public.schedules_enforce_factory_work() IS
  '工場作業は訪問かつ未帰社のときだけ残す。帰社・日付変更・区分変更で外す。';

COMMIT;

NOTIFY pgrst, 'reload schema';
