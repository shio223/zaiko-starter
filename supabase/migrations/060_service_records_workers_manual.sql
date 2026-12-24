-- ============================================================
-- 060: サービス実績の作業者手修正フラグ
--
-- 059 の後に適用する。058 / 059 は再適用しない。
--   ・作業者をサービス実績側で直した行は workers_manual で識別する
--   ・予定の再同期で作業者を上書きしない
-- 戻す: supabase/rollback/060_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS workers_manual BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.service_records.workers_manual IS
  'サービス実績側で作業者を手修正した。予定の再同期で上書きしない。カレンダーへは書き戻さない。';

COMMIT;
