-- 030: 複数日の予定と仮予定（既存行はそのまま残す追加変更）
-- is_tentative: 仮予定なら true。既存行は確定予定（false）
-- series_id: 同じ複数日予定の各日を結ぶ ID。1日だけの予定は null
-- series_start / series_end: 登録時の開始日・終了日
-- series_index: 期間内の何日目か（初日 = 1）
-- series_length: 期間の日数

BEGIN;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS is_tentative BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS series_id UUID,
  ADD COLUMN IF NOT EXISTS series_start DATE,
  ADD COLUMN IF NOT EXISTS series_end DATE,
  ADD COLUMN IF NOT EXISTS series_index INTEGER,
  ADD COLUMN IF NOT EXISTS series_length INTEGER;

CREATE INDEX IF NOT EXISTS schedules_series_id_idx
  ON public.schedules (series_id);

COMMENT ON COLUMN public.schedules.is_tentative IS
  '仮予定なら true。確定予定は false';
COMMENT ON COLUMN public.schedules.series_id IS
  '複数日予定のまとまり。1日だけの予定は null';

COMMIT;

NOTIFY pgrst, 'reload schema';
