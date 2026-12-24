-- ============================================================
-- 061: 予定変更理由と、納品・巡回の訪問種別
--
-- 060 の後に適用する。059 は再適用しない。
--   ・schedules.schedule_changed_reason を追加する（任意の自由入力）
--   ・schedules.visit_kind を追加する（customer / delivery / patrol）
--     納品・巡回はお客様先と同じ visit として保存し、種別だけ分ける
-- 既存の予定変更フラグと予定本文は変更しない。
-- 戻す: supabase/rollback/061_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS schedule_changed_reason TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.schedules.schedule_changed_reason IS
  '予定変更の理由。任意。サービス実績の作業内容や備考は自動では変えない。';

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS visit_kind TEXT NOT NULL DEFAULT 'customer';

ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_visit_kind_check;

ALTER TABLE public.schedules
  ADD CONSTRAINT schedules_visit_kind_check
  CHECK (visit_kind IN ('customer', 'delivery', 'patrol'));

COMMENT ON COLUMN public.schedules.visit_kind IS
  'お客様先予定の種別。customer=お客様先、delivery=納品、patrol=巡回。visit 以外では customer のまま。';

COMMIT;
