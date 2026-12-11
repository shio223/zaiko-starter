-- 033 の巻き戻し。予定データは削除しない。
ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_case_owner_check;
ALTER TABLE public.schedules
  DROP COLUMN IF EXISTS case_owner;
