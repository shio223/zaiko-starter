-- 社員ごとの固定休曜日。
-- 予定（schedules）、休み希望、営業日設定、社員マスタの既存行は更新しない。
-- 隆二さんに該当する社員IDは本番に無い。隆仁さん（7edd51ec-96c8-4470-8afd-59d714df0be1）は別人なので登録しない。

BEGIN;

CREATE TABLE IF NOT EXISTS public.schedule_member_fixed_offs (
  member_id UUID PRIMARY KEY
    REFERENCES public.schedule_members(id) ON DELETE CASCADE,
  off_weekdays SMALLINT[] NOT NULL DEFAULT '{}',
  effective_from DATE NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT schedule_member_fixed_offs_weekdays_check CHECK (
    off_weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]
  )
);

COMMENT ON TABLE public.schedule_member_fixed_offs IS
  '社員IDごとの固定休曜日。0=日 … 6=土。適用開始日より前には効かない。名前では判定しない。';
COMMENT ON COLUMN public.schedule_member_fixed_offs.off_weekdays IS
  '終日休みにする曜日。空は固定休みなし。有給・午前休・午後休の休み希望とは別。';
COMMENT ON COLUMN public.schedule_member_fixed_offs.effective_from IS
  'この日付以降に固定休みを表示する。過去の予定行は変更しない。';

CREATE TABLE IF NOT EXISTS public.schedule_member_fixed_off_exceptions (
  member_id UUID NOT NULL
    REFERENCES public.schedule_members(id) ON DELETE CASCADE,
  work_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (member_id, work_date)
);

COMMENT ON TABLE public.schedule_member_fixed_off_exceptions IS
  '固定休みをその日だけ解除する臨時出勤。予定と休み希望は変更しない。';

DROP TRIGGER IF EXISTS schedule_member_fixed_offs_set_updated_at
  ON public.schedule_member_fixed_offs;
CREATE TRIGGER schedule_member_fixed_offs_set_updated_at
  BEFORE UPDATE ON public.schedule_member_fixed_offs
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

ALTER TABLE public.schedule_member_fixed_offs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_member_fixed_off_exceptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.schedule_member_fixed_offs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.schedule_member_fixed_off_exceptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.schedule_member_fixed_offs TO service_role;
GRANT ALL ON TABLE public.schedule_member_fixed_off_exceptions TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
