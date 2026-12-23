-- ============================================================
-- 056: Excel取り込みと過去実績の表示専用チケット
--
-- 054 / 055 の後に適用する。
--   ・Excel の半角表記を実績へ残せるよう CHECK を広げる
--   ・取込バッチと行の出典を残す
--   ・行指紋は索引だけ。同じ指紋でも行を消さない
--   ・予定同期は import 行を更新しない
-- 実績データの投入はこの SQL では行わない。
-- 戻す: supabase/rollback/056_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_category_check;
ALTER TABLE public.service_records
  ADD CONSTRAINT service_records_category_check CHECK (
    category IN (
      '', '整備', '突発', '試運転', 'クレーム', 'ｸﾚｰﾑ', '巡回', '突発（S）', '納品', 'その他'
    )
  );

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_report_check;
ALTER TABLE public.service_records
  ADD CONSTRAINT service_records_report_check CHECK (
    report_status IN (
      '',
      '用紙/当日渡し',
      'データ/メール',
      'ﾃﾞｰﾀ/ﾒｰﾙ',
      'データ/郵送',
      'ﾃﾞｰﾀ/郵送',
      'データ/FAX',
      'ﾃﾞｰﾀ/FAX',
      '無（不要）',
      '－',
      '未送付'
    )
  );

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS import_batch_id UUID;
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS source_file TEXT NOT NULL DEFAULT '';
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS source_sheet TEXT NOT NULL DEFAULT '';
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS source_row INTEGER;
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS row_fingerprint TEXT NOT NULL DEFAULT '';
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS import_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS work_date_text TEXT NOT NULL DEFAULT '';
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS matched_schedule_id UUID;
ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS matched_emergency_id UUID;

CREATE TABLE IF NOT EXISTS public.service_record_import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status TEXT NOT NULL DEFAULT 'preview'
    CHECK (status IN ('preview', 'confirmed', 'cancelled')),
  official_from DATE NOT NULL DEFAULT DATE '2025-06-01',
  official_to DATE NOT NULL DEFAULT DATE '2026-12-23',
  calendar_from DATE NOT NULL DEFAULT DATE '2025-06-01',
  calendar_to DATE NOT NULL DEFAULT DATE '2026-11-29',
  preview JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
);

COMMENT ON TABLE public.service_record_import_batches IS
  'Excel取込のプレビューと確定。確定前は実績行を作らない。';

CREATE INDEX IF NOT EXISTS idx_service_records_import_batch
  ON public.service_records (import_batch_id);

CREATE INDEX IF NOT EXISTS idx_service_records_fingerprint
  ON public.service_records (row_fingerprint);

CREATE INDEX IF NOT EXISTS idx_service_records_import_locked
  ON public.service_records (work_date, import_locked)
  WHERE source_kind = 'import';

COMMENT ON COLUMN public.service_records.row_fingerprint IS
  '出典確認用。一意制約にはしない。同じ指紋でも別機械・別作業は残す。';
COMMENT ON COLUMN public.service_records.import_locked IS
  'Excel取込の正式記録。予定同期では更新しない。';
COMMENT ON COLUMN public.service_records.matched_schedule_id IS
  '照合した既存予定。参照用。予定保存で実績本文は上書きしない。';

ALTER TABLE public.service_record_import_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.service_record_import_batches FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.service_record_import_batches TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'service_records_import_batch_fk'
  ) THEN
    ALTER TABLE public.service_records
      ADD CONSTRAINT service_records_import_batch_fk
      FOREIGN KEY (import_batch_id)
      REFERENCES public.service_record_import_batches(id);
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
