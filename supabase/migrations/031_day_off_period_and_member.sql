-- 031: 休み希望の時間帯と担当者「隆仁」
-- 既存の休み希望は終日として扱う。既存の担当者・予定は変更しない。

BEGIN;

ALTER TABLE public.schedule_day_off_requests
  ADD COLUMN IF NOT EXISTS period TEXT NOT NULL DEFAULT 'all_day';

ALTER TABLE public.schedule_day_off_requests
  DROP CONSTRAINT IF EXISTS schedule_day_off_requests_period_check;

ALTER TABLE public.schedule_day_off_requests
  ADD CONSTRAINT schedule_day_off_requests_period_check
  CHECK (period IN ('all_day', 'am', 'pm'));

COMMENT ON COLUMN public.schedule_day_off_requests.period IS
  '休み希望の時間帯。all_day=終日 / am=AM / pm=PM。既存行は終日';

CREATE OR REPLACE FUNCTION public.save_day_off_requests_with_period(
  p_date DATE,
  p_member_ids UUID[],
  p_periods TEXT[]
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_member_ids UUID[] := COALESCE(p_member_ids, ARRAY[]::UUID[]);
  v_periods TEXT[] := COALESCE(p_periods, ARRAY[]::TEXT[]);
  v_count INTEGER;
  v_index INTEGER;
  v_period TEXT;
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'p_date is required' USING ERRCODE = '22004';
  END IF;

  IF COALESCE(array_length(v_member_ids, 1), 0) <> COALESCE(array_length(v_periods, 1), 0) THEN
    RAISE EXCEPTION 'member ids and periods must have the same length' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.schedule_day_off_requests
  WHERE request_date = p_date
    AND NOT (member_id = ANY (v_member_ids));

  IF COALESCE(array_length(v_member_ids, 1), 0) > 0 THEN
    FOR v_index IN 1 .. array_length(v_member_ids, 1)
    LOOP
      v_period := COALESCE(NULLIF(btrim(v_periods[v_index]), ''), 'all_day');
      IF v_period NOT IN ('all_day', 'am', 'pm') THEN
        v_period := 'all_day';
      END IF;

      INSERT INTO public.schedule_day_off_requests (request_date, member_id, period)
      VALUES (p_date, v_member_ids[v_index], v_period)
      ON CONFLICT (request_date, member_id)
      DO UPDATE SET period = EXCLUDED.period;
    END LOOP;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.schedule_day_off_requests
  WHERE request_date = p_date;

  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.save_day_off_requests_with_period(DATE, UUID[], TEXT[]) IS
  '休み希望を時間帯付きで保存する。既存の save_day_off_requests は変更しない';

-- 028 と同じく業務 RPC は BFF（service_role）専用。authenticated からは直接呼べない。
REVOKE ALL ON FUNCTION public.save_day_off_requests_with_period(DATE, UUID[], TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_day_off_requests_with_period(DATE, UUID[], TEXT[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_day_off_requests_with_period(DATE, UUID[], TEXT[]) TO service_role;

INSERT INTO public.schedule_members (name, display_order, is_active)
SELECT
  '隆仁',
  COALESCE((SELECT MAX(display_order) FROM public.schedule_members), 0) + 10,
  TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM public.schedule_members WHERE name = '隆仁'
);

UPDATE public.schedule_members
SET is_active = TRUE
WHERE name = '隆仁'
  AND is_active = FALSE;

COMMIT;

NOTIFY pgrst, 'reload schema';
