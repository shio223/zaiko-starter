-- 月間予定のチケット表示列。予定の日付・担当者・作業内容は変えない。
-- 連続工事は series_id 単位で1列に固定し、1日予定は schedule_id 単位で持つ。
-- 既存の schedules 行は更新しない。適用は承認後。
-- anon / authenticated には権限を付けない。画面は端末認証済みの BFF（service_role）だけが読む。

BEGIN;

CREATE TABLE IF NOT EXISTS public.schedule_month_lanes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id UUID REFERENCES public.schedules (id) ON DELETE CASCADE,
  series_id UUID,
  lane INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT schedule_month_lanes_lane_range CHECK (lane >= 0 AND lane < 80),
  CONSTRAINT schedule_month_lanes_one_target CHECK (
    (schedule_id IS NOT NULL AND series_id IS NULL)
    OR (schedule_id IS NULL AND series_id IS NOT NULL)
  )
);

COMMENT ON TABLE public.schedule_month_lanes IS
  '月間予定の表示列。工事日付や担当者は持たず、左右の位置だけを保存する。';

CREATE UNIQUE INDEX IF NOT EXISTS schedule_month_lanes_schedule_uidx
  ON public.schedule_month_lanes (schedule_id)
  WHERE schedule_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS schedule_month_lanes_series_uidx
  ON public.schedule_month_lanes (series_id)
  WHERE series_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.schedule_month_lanes_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS schedule_month_lanes_set_updated_at ON public.schedule_month_lanes;
CREATE TRIGGER schedule_month_lanes_set_updated_at
  BEFORE UPDATE ON public.schedule_month_lanes
  FOR EACH ROW
  EXECUTE FUNCTION public.schedule_month_lanes_set_updated_at();

ALTER TABLE public.schedule_month_lanes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.schedule_month_lanes FROM PUBLIC;
REVOKE ALL ON TABLE public.schedule_month_lanes FROM anon;
REVOKE ALL ON TABLE public.schedule_month_lanes FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.schedule_month_lanes TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_schedule_month_lanes()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted INTEGER := 0;
  v_count INTEGER;
BEGIN
  DELETE FROM public.schedule_month_lanes AS lanes
  WHERE lanes.schedule_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.schedules WHERE schedules.id = lanes.schedule_id
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_deleted := v_deleted + v_count;

  DELETE FROM public.schedule_month_lanes AS lanes
  WHERE lanes.series_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.schedules
      WHERE schedules.series_id = lanes.series_id
        AND COALESCE(schedules.series_length, 1) > 1
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_deleted := v_deleted + v_count;

  DELETE FROM public.schedule_month_lanes AS lanes
  WHERE lanes.schedule_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.schedules
      WHERE schedules.id = lanes.schedule_id
        AND schedules.series_id IS NOT NULL
        AND COALESCE(schedules.series_length, 1) > 1
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_deleted := v_deleted + v_count;

  RETURN v_deleted;
END;
$$;

CREATE OR REPLACE FUNCTION public.schedule_month_lanes_after_schedule_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.cleanup_schedule_month_lanes();
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS schedules_cleanup_month_lanes ON public.schedules;
CREATE TRIGGER schedules_cleanup_month_lanes
  AFTER DELETE OR UPDATE OF series_id, series_length, schedule_date
  ON public.schedules
  FOR EACH ROW
  EXECUTE FUNCTION public.schedule_month_lanes_after_schedule_change();

CREATE OR REPLACE FUNCTION public.schedule_month_lanes_revision()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT COUNT(*)::text || ':' || COALESCE(MAX(updated_at)::text, '')
      FROM public.schedule_month_lanes
    ),
    '0:'
  );
$$;

CREATE OR REPLACE FUNCTION public.save_schedule_month_lanes(
  p_rows JSONB,
  p_expected_revision TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row JSONB;
  v_schedule_id UUID;
  v_series_id UUID;
  v_lane INTEGER;
  v_revision TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('save_schedule_month_lanes'));

  v_revision := public.schedule_month_lanes_revision();
  IF p_expected_revision IS NULL OR p_expected_revision <> v_revision THEN
    RAISE EXCEPTION '他の端末で予定の並びが更新されました。最新の並びを確認してください。';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION '並び順の保存内容が不正です。';
  END IF;

  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows)
  LOOP
    v_schedule_id := NULLIF(v_row->>'schedule_id', '')::UUID;
    v_series_id := NULLIF(v_row->>'series_id', '')::UUID;
    v_lane := (v_row->>'lane')::INTEGER;

    IF v_lane IS NULL OR v_lane < 0 OR v_lane >= 80 THEN
      RAISE EXCEPTION '並び順の列が不正です。';
    END IF;
    IF (v_schedule_id IS NULL) = (v_series_id IS NULL) THEN
      RAISE EXCEPTION '並び順の対象が不正です。';
    END IF;

    IF v_series_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.schedules WHERE series_id = v_series_id
      ) THEN
        RAISE EXCEPTION '連続工事が見つかりません。';
      END IF;
      DELETE FROM public.schedule_month_lanes
      WHERE schedule_id IN (
        SELECT id FROM public.schedules WHERE series_id = v_series_id
      );
      INSERT INTO public.schedule_month_lanes (series_id, lane)
      VALUES (v_series_id, v_lane)
      ON CONFLICT (series_id) WHERE series_id IS NOT NULL
      DO UPDATE SET lane = EXCLUDED.lane, updated_at = NOW();
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM public.schedules WHERE id = v_schedule_id
      ) THEN
        RAISE EXCEPTION '予定が見つかりません。';
      END IF;
      INSERT INTO public.schedule_month_lanes (schedule_id, lane)
      VALUES (v_schedule_id, v_lane)
      ON CONFLICT (schedule_id) WHERE schedule_id IS NOT NULL
      DO UPDATE SET lane = EXCLUDED.lane, updated_at = NOW();
    END IF;
  END LOOP;

  PERFORM public.cleanup_schedule_month_lanes();
  RETURN public.schedule_month_lanes_revision();
END;
$$;

REVOKE ALL ON FUNCTION public.schedule_month_lanes_revision() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.schedule_month_lanes_revision() FROM anon;
REVOKE ALL ON FUNCTION public.schedule_month_lanes_revision() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_month_lanes_revision() TO service_role;

REVOKE ALL ON FUNCTION public.save_schedule_month_lanes(JSONB, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_schedule_month_lanes(JSONB, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.save_schedule_month_lanes(JSONB, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.save_schedule_month_lanes(JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.schedule_month_lanes_set_updated_at() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.schedule_month_lanes_set_updated_at() FROM anon;
REVOKE ALL ON FUNCTION public.schedule_month_lanes_set_updated_at() FROM authenticated;

REVOKE ALL ON FUNCTION public.cleanup_schedule_month_lanes() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cleanup_schedule_month_lanes() FROM anon;
REVOKE ALL ON FUNCTION public.cleanup_schedule_month_lanes() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_schedule_month_lanes() TO service_role;

REVOKE ALL ON FUNCTION public.schedule_month_lanes_after_schedule_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.schedule_month_lanes_after_schedule_change() FROM anon;
REVOKE ALL ON FUNCTION public.schedule_month_lanes_after_schedule_change() FROM authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
