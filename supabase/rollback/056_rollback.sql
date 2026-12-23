-- 056 ロールバック。取込列とバッチ表を外し、054 の CHECK へ戻す。
-- 取込済み実績行がある場合は、先に source_kind='import' の行を退避すること。

BEGIN;

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_import_batch_fk;

DROP INDEX IF EXISTS public.idx_service_records_import_batch;
DROP INDEX IF EXISTS public.idx_service_records_fingerprint;
DROP INDEX IF EXISTS public.idx_service_records_import_locked;

ALTER TABLE public.service_records DROP COLUMN IF EXISTS import_batch_id;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS source_file;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS source_sheet;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS source_row;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS row_fingerprint;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS import_locked;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS work_date_text;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS matched_schedule_id;
ALTER TABLE public.service_records DROP COLUMN IF EXISTS matched_emergency_id;

DROP TABLE IF EXISTS public.service_record_import_batches;

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_category_check;
ALTER TABLE public.service_records
  ADD CONSTRAINT service_records_category_check CHECK (
    category IN ('', '整備', '突発', '試運転', 'クレーム', '巡回', '突発（S）', '納品', 'その他')
  );

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_report_check;
ALTER TABLE public.service_records
  ADD CONSTRAINT service_records_report_check CHECK (
    report_status IN ('', '用紙/当日渡し', 'データ/メール', 'データ/郵送', 'データ/FAX', '無（不要）', '－', '未送付')
  );

COMMIT;

NOTIFY pgrst, 'reload schema';
