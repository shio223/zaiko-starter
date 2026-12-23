-- ============================================================
-- 057: 日付未確定の複数日工事を、元の日付表記のまま残す
--
-- 056 の後に適用する。
--   ・作業日を空にできるようにする
--   ・元の日付表記 work_date_text を必須の手がかりにする
--   ・一覧用に出典シートの年月 source_month を残す
-- 日付の決定や行の分割はしない。
-- 戻す: supabase/rollback/057_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  ALTER COLUMN work_date DROP NOT NULL;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS source_month TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'service_records_work_date_or_text'
  ) THEN
    ALTER TABLE public.service_records
      ADD CONSTRAINT service_records_work_date_or_text
      CHECK (
        work_date IS NOT NULL
        OR (source_kind = 'import' AND work_date_text <> '')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_service_records_source_month
  ON public.service_records (source_month, record_status)
  WHERE work_date IS NULL;

CREATE INDEX IF NOT EXISTS idx_service_records_import_calendar
  ON public.service_records (work_date, record_status)
  WHERE source_kind = 'import';

CREATE UNIQUE INDEX IF NOT EXISTS service_records_import_source_uidx
  ON public.service_records (source_file, source_sheet, source_row)
  WHERE source_kind = 'import'
    AND source_file <> ''
    AND source_sheet <> ''
    AND source_row IS NOT NULL;

COMMENT ON COLUMN public.service_records.work_date IS
  '確定した作業日。複数日表記の行は空のままにし、表示は work_date_text を使う。';
COMMENT ON COLUMN public.service_records.source_month IS
  '出典シートの年月 YYYY-MM。日付未確定行の月表示に使う。作業日の決定ではない。';

COMMIT;

NOTIFY pgrst, 'reload schema';
