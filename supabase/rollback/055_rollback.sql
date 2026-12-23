-- 055 ロールバック。希望月・部品待ち・売上なし列を外す。予定と保留工事の本文は消さない。

BEGIN;

ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_sales_status_exclusive;

ALTER TABLE public.schedules
  DROP COLUMN IF EXISTS sales_none;

ALTER TABLE public.held_works
  DROP CONSTRAINT IF EXISTS held_works_preferred_month_check;

ALTER TABLE public.held_works
  DROP COLUMN IF EXISTS parts_waiting;

ALTER TABLE public.held_works
  DROP COLUMN IF EXISTS preferred_month;

COMMIT;

NOTIFY pgrst, 'reload schema';
