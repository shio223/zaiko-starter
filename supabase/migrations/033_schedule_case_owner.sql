-- 033: 案件担当者（現場の作業担当者とは別）
-- 既存予定は未設定（NULL）のまま。既存データから担当者を推測しない。
-- RLS・権限・既存列は変更しない。

BEGIN;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS case_owner TEXT;

ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_case_owner_check;

ALTER TABLE public.schedules
  ADD CONSTRAINT schedules_case_owner_check
  CHECK (
    case_owner IS NULL
    OR case_owner IN ('衣笠', '蔵元', '深澤', '塩田')
  );

COMMENT ON COLUMN public.schedules.case_owner IS
  '案件担当者。衣笠 / 蔵元 / 深澤 / 塩田。未設定は NULL。現場の作業担当者とは別';

COMMIT;

NOTIFY pgrst, 'reload schema';
