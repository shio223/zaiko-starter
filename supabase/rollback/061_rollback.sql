-- 061 ロールバック。予定変更理由と訪問種別の列だけ外す。予定本文と予定変更フラグは残す。

BEGIN;

ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_visit_kind_check;

ALTER TABLE public.schedules
  DROP COLUMN IF EXISTS visit_kind;

ALTER TABLE public.schedules
  DROP COLUMN IF EXISTS schedule_changed_reason;

COMMIT;
