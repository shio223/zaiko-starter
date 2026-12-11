-- 031 の巻き戻し。担当者「隆仁」は予定に使われている可能性があるため削除しない。
DROP FUNCTION IF EXISTS public.save_day_off_requests_with_period(DATE, UUID[], TEXT[]);
ALTER TABLE public.schedule_day_off_requests
  DROP CONSTRAINT IF EXISTS schedule_day_off_requests_period_check;
ALTER TABLE public.schedule_day_off_requests
  DROP COLUMN IF EXISTS period;
