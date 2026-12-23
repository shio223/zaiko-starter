-- 057 ロールバック。日付未確定の取込行がある場合は、先に退避すること。

BEGIN;

DROP INDEX IF EXISTS public.idx_service_records_source_month;
DROP INDEX IF EXISTS public.service_records_import_source_uidx;
DROP INDEX IF EXISTS public.idx_service_records_import_calendar;

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_work_date_or_text;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS source_month;

UPDATE public.service_records
SET work_date = DATE '1970-01-01'
WHERE work_date IS NULL;

ALTER TABLE public.service_records
  ALTER COLUMN work_date SET NOT NULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
