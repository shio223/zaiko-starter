-- ============================================================
-- 072: サービス実績の設備名手修正フラグ
--
-- 069 の後に適用する。064 / 065 / 070 / 071 には依存しない。
-- 066 / 067 / 068 / 069 は再適用しない。
--   ・service_records.facility_name_manual を追加する
--   ・既存行は FALSE。既存の設備名本文は書き換えない
--   ・手修正した設備名はカレンダー再同期で上書きしない
--   ・サービス実績の設備名はカレンダーへ書き戻さない
-- 戻す: supabase/rollback/072_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS facility_name_manual BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.service_records.facility_name IS
  '設備名。カレンダー機器から同期する。サービス実績側で直せる。Excel移行行も編集できる。';

COMMENT ON COLUMN public.service_records.facility_name_manual IS
  'サービス実績側で設備名を手修正した。予定の再同期で上書きしない。カレンダーへは書き戻さない。';

COMMIT;

NOTIFY pgrst, 'reload schema';
