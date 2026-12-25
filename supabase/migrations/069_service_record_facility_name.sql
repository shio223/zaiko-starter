-- ============================================================
-- 069: サービス実績の設備名
--
-- 066 の後に適用できる。064 / 065 / 067 / 068 には依存しない。
-- 064 / 065 / 067 / 068 を後から適用しても、この変更とは衝突しない。
-- 本番は 066 適用済み。067 / 068 が未適用でも 069 を先に適用できる。
--   ・service_records.facility_name を追加する
--   ・既存の Excel 移行行は空欄（DEFAULT ''）。既存本文は書き換えない
--   ・カレンダー機器の facility_name を機器ごとに同期する（同期処理は 066 の列を読む）
-- 戻す: supabase/rollback/069_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS facility_name TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.service_records.facility_name IS
  '設備名。カレンダー機器から同期する。サービス実績側では編集しない。Excel移行行は空欄。';

COMMIT;

NOTIFY pgrst, 'reload schema';
