-- ============================================================
-- 055: 保留工事の希望月・部品待ち、売上完と売上なしの排他
--
-- 054 の後に適用する。044 は再適用しない。
-- 既存の予定・保留工事は更新しない。初期値は希望月なし、部品待ちなし、売上なしなし。
-- 戻す: supabase/rollback/055_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS preferred_month SMALLINT;

ALTER TABLE public.held_works
  ADD COLUMN IF NOT EXISTS parts_waiting BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'held_works_preferred_month_check'
  ) THEN
    ALTER TABLE public.held_works
      ADD CONSTRAINT held_works_preferred_month_check
      CHECK (preferred_month IS NULL OR (preferred_month >= 1 AND preferred_month <= 12));
  END IF;
END $$;

COMMENT ON COLUMN public.held_works.preferred_month IS
  '希望月。1〜12。未設定は null。カレンダーへは出さない。';
COMMENT ON COLUMN public.held_works.parts_waiting IS
  '部品待ち。任意。希望月とは独立。';

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS sales_none BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'schedules_sales_status_exclusive'
  ) THEN
    ALTER TABLE public.schedules
      ADD CONSTRAINT schedules_sales_status_exclusive
      CHECK (NOT (sales_completed AND sales_none));
  END IF;
END $$;

COMMENT ON COLUMN public.schedules.sales_none IS
  '売上なし。売上完とは同時に立てない。連続日程は同じ series_id で揃える。';

COMMIT;

NOTIFY pgrst, 'reload schema';
