-- 034: 営業日・休日の個別設定 + 訪問1件あたり2台目の機器欄
-- 既存予定・担当者・休み希望・認証データは変更しない（追加のみ）。
-- 営業日ルールの初期値（月〜金＋第1・第3土曜）はアプリ側の既定値。
-- 後から営業日設定を変えても、登録済み予定は自動では直さない。

BEGIN;

-- ----- 営業日の個別上書き（祝日・お盆・臨時出勤など） -----
CREATE TABLE IF NOT EXISTS public.schedule_business_day_overrides (
  override_date DATE PRIMARY KEY,
  is_business_day BOOLEAN NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID NULL
);

COMMENT ON TABLE public.schedule_business_day_overrides IS
  '会社の営業日・休日の個別設定。未登録の日はアプリ既定（月〜金＋第1・第3土曜）を使う。';
COMMENT ON COLUMN public.schedule_business_day_overrides.is_business_day IS
  'true=営業日（臨時出勤含む） / false=休日（祝日・お盆・年末年始など）';

CREATE INDEX IF NOT EXISTS idx_schedule_business_day_overrides_is_business
  ON public.schedule_business_day_overrides (is_business_day);

ALTER TABLE public.schedule_business_day_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "zaiko_web_schedule_business_day_overrides_select"
  ON public.schedule_business_day_overrides;
CREATE POLICY "zaiko_web_schedule_business_day_overrides_select"
  ON public.schedule_business_day_overrides
  FOR SELECT
  TO authenticated, anon, service_role
  USING (true);

-- 書き込みは BFF（service_role）のみ
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.schedule_business_day_overrides FROM anon, authenticated;
GRANT SELECT ON public.schedule_business_day_overrides TO anon, authenticated;
GRANT ALL ON public.schedule_business_day_overrides TO service_role;

-- ----- 2台目の機器（既存予定は空文字＝1台扱い） -----
ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS equipment_name_2 TEXT NOT NULL DEFAULT '';

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS inspection_type_2 TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.schedules.equipment_name_2 IS
  '2台目の機器名。空文字＝1台のみ。1つの訪問予定のまま扱う。';
COMMENT ON COLUMN public.schedules.inspection_type_2 IS
  '2台目の作業内容。空文字可。';

-- 2台目だけ担当を分けるとき用（空配列＝共通の schedule_assignments を使う）
ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS equipment2_member_ids UUID[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN public.schedules.equipment2_member_ids IS
  '2台目専用の作業担当者。空＝予定全体の担当者を共用。';

COMMIT;

NOTIFY pgrst, 'reload schema';
