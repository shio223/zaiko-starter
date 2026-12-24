-- ============================================================
-- 062: サービス実績削除の論理削除と復元用メタデータ
--
-- 061 の後に適用する。060 / 061 は再適用しない。
--   ・実績行は物理削除せず、非表示と削除日時・削除端末・元データを残す
--   ・サービス実績画面からカレンダーも消す場合は、予定行を deleted_at で隠す
--   ・既存の予定編集画面の物理削除は、このマイグレーションでは変えない
-- 既存の実績本文・予定本文は変更しない。
-- 戻す: supabase/rollback/062_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS deleted_by TEXT NOT NULL DEFAULT '';

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS deleted_mode TEXT NOT NULL DEFAULT '';

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS deleted_snapshot JSONB;

COMMENT ON COLUMN public.service_records.deleted_at IS
  'サービス実績画面から非表示にした日時。未削除は NULL。';
COMMENT ON COLUMN public.service_records.deleted_by IS
  '削除した端末または利用者の識別子。';
COMMENT ON COLUMN public.service_records.deleted_mode IS
  'record=実績のみ、record_and_calendar=実績とカレンダー。';
COMMENT ON COLUMN public.service_records.deleted_snapshot IS
  '削除時点の実績内容。将来の管理者復元用。';

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS deleted_by TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.schedules.deleted_at IS
  'サービス実績画面からカレンダーも消したときの論理削除日時。未削除は NULL。既存の予定編集画面の物理削除とは別。';
COMMENT ON COLUMN public.schedules.deleted_by IS
  '論理削除した端末または利用者の識別子。';

CREATE TABLE IF NOT EXISTS public.service_record_deletions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id UUID NOT NULL,
  schedule_id UUID,
  machine_key UUID,
  emergency_id UUID,
  source_kind TEXT NOT NULL DEFAULT '',
  delete_mode TEXT NOT NULL
    CHECK (delete_mode IN ('record', 'record_and_calendar')),
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_by TEXT NOT NULL DEFAULT '',
  record_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  calendar_snapshot JSONB,
  calendar_action TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_service_record_deletions_record
  ON public.service_record_deletions (record_id, deleted_at DESC);

CREATE INDEX IF NOT EXISTS idx_schedules_deleted_at
  ON public.schedules (deleted_at)
  WHERE deleted_at IS NOT NULL;

COMMENT ON TABLE public.service_record_deletions IS
  'サービス実績の削除履歴。元データ、関連ID、削除日時、削除端末を保持する。';

ALTER TABLE public.service_record_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.service_record_deletions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.service_record_deletions TO service_role;

COMMIT;
