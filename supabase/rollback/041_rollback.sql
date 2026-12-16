-- ============================================================
-- 041 ロールバック
-- 工場作業の列・制約・トリガーだけを外す。
-- 予定本体、機器、担当者、帰社時刻、突発は残す。
-- 工場作業フラグだけは失われる。
-- ============================================================

BEGIN;

DROP TRIGGER IF EXISTS schedules_enforce_factory_work ON public.schedules;
DROP FUNCTION IF EXISTS public.schedules_enforce_factory_work();

ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_factory_work_excludes_returned;

ALTER TABLE public.schedules
  DROP COLUMN IF EXISTS is_factory_work;

COMMIT;

NOTIFY pgrst, 'reload schema';
