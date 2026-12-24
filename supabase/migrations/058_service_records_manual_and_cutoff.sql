-- ============================================================
-- 058: サービス実績の手動編集フラグと、12/23以前のカレンダー由来非表示
--
-- 057 の後に適用する。054〜057 は再適用しない。
--   ・作業内容の手動修正を work_content_manual で識別する
--   ・機械番号の手動入力を machine_number_manual で識別する
--   ・2026-12-23 以前の visit / emergency 実績は表示対象から外す
--     （物理削除しない。Excel移行・手動追加は変更しない）
-- 戻す: supabase/rollback/058_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS work_content_manual BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS machine_number_manual BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.service_records.work_content_manual IS
  'サービス実績側で作業内容を手修正した。予定の再同期で上書きしない。';
COMMENT ON COLUMN public.service_records.machine_number_manual IS
  'サービス実績側で機械番号を手入力した。予定の再同期で上書きしない。';

UPDATE public.service_records
SET record_status = 'hidden'
WHERE source_kind IN ('visit', 'emergency')
  AND work_date IS NOT NULL
  AND work_date <= DATE '2026-12-23'
  AND record_status = 'active';

COMMIT;
