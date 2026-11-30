-- ============================================================
-- 023: 突発対応（今日の配置で、予定の先から別のお客様先へ向かう）
--
-- 考え方:
--   元の予定（schedules の1行）はそのまま残し、その予定に紐付く「突発対応」を別テーブルで持つ。
--   元の予定の行は更新も削除もしない。突発対応は1つの予定につき最大1件。
--   突発対応を取り消すと、突発対応の行だけが消え、元の予定は元のまま。
--
-- 追加するもの:
--   1. schedule_emergencies            突発対応（依頼者・出頭先・機器名・作業内容・備考・帰社日時）
--   2. schedule_emergency_assignments  突発対応の担当者（初期値は元の予定の担当者）
--   3. RPC（すべて SECURITY INVOKER。テーブル側の RLS がそのまま効く）
--        start_schedule_emergency(p_schedule_id)               突発対応を始める（既にあればその id を返す）
--        save_schedule_emergency(p_id, p_data, p_member_ids)   内容と担当者を保存する
--        set_schedule_emergency_returned(p_id, p_returned)     突発対応先からの帰社／取り消し
--        cancel_schedule_emergency(p_id)                       突発対応を取り消す（突発対応の行だけ削除）
--
-- 帰社の状態:
--   元の予定の returned_at（018）は、この migration では変更しない。
--   突発対応がある間は、画面が「突発対応の returned_at」を、その予定の帰社状態として表示する
--   （突発対応先から帰社 = その予定の担当者が帰社）。突発対応を取り消すと元の予定の状態に戻る。
--   状態を2か所に書き写さないので、元の予定と突発対応の状態が食い違うことはない。
--
-- 変更しないもの:
--   schedules・schedule_assignments・schedule_members のデータと構造、016〜022 の RPC
--   （022 の save_schedule / save_scanned_schedule、018 の set_schedule_returned を含む）、在庫系テーブル・RPC。
--
-- 前提: 016（schedules）・019（is_app_user）が適用済みであること（017・018・020・021・022 には依存しない）。
-- 元の予定を削除したときは、その予定に紐付く突発対応も一緒に消える（担当者の割り当てと同じ扱い）。
-- 戻す場合: supabase/rollback/023_rollback.sql
-- 実行: Supabase SQL Editor。再実行しても結果は同じ。
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.schedules') IS NULL THEN
    RAISE EXCEPTION '016（schedules）が未適用です。先に 016 を適用してください。';
  END IF;
  IF to_regprocedure('public.is_app_user()') IS NULL THEN
    RAISE EXCEPTION '019（is_app_user）が未適用です。先に 019 を適用してください。';
  END IF;
END $$;

BEGIN;

-- ------------------------------------------------------------
-- 1. 突発対応
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schedule_emergencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 元の予定（1つの予定に突発対応は最大1件）
  schedule_id UUID NOT NULL UNIQUE
    REFERENCES public.schedules(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL DEFAULT '',
  site_name TEXT NOT NULL DEFAULT '',
  equipment_name TEXT NOT NULL DEFAULT '',
  inspection_type TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  -- NULL = 未帰社
  returned_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.schedule_emergencies IS
  '突発対応。元の予定（schedules）に紐付き、元の予定は変更しない。取り消すとこの行だけ消える';
COMMENT ON COLUMN public.schedule_emergencies.returned_at IS
  '突発対応先からの帰社日時（NULL=未帰社）。突発対応がある間は、元の予定の帰社状態として表示する';

DROP TRIGGER IF EXISTS schedule_emergencies_set_updated_at ON public.schedule_emergencies;
CREATE TRIGGER schedule_emergencies_set_updated_at
  BEFORE UPDATE ON public.schedule_emergencies
  FOR EACH ROW
  EXECUTE FUNCTION public.schedule_set_updated_at();

-- ------------------------------------------------------------
-- 2. 突発対応の担当者
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schedule_emergency_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  emergency_id UUID NOT NULL
    REFERENCES public.schedule_emergencies(id) ON DELETE CASCADE,
  member_id UUID NOT NULL
    REFERENCES public.schedule_members(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT schedule_emergency_assignments_unique UNIQUE (emergency_id, member_id)
);

COMMENT ON TABLE public.schedule_emergency_assignments IS
  '突発対応の担当者。作成時は元の予定の担当者をコピーし、あとから変更できる';

CREATE INDEX IF NOT EXISTS idx_schedule_emergency_assignments_member_id
  ON public.schedule_emergency_assignments (member_id);

-- ------------------------------------------------------------
-- 3. RLS（019・020 と同じ: ログイン済み かつ is_app_user() のみ。anon は不可）
-- ------------------------------------------------------------
ALTER TABLE public.schedule_emergencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_emergency_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS app_user_all ON public.schedule_emergencies;
CREATE POLICY app_user_all
  ON public.schedule_emergencies
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_app_user()))
  WITH CHECK ((SELECT public.is_app_user()));

DROP POLICY IF EXISTS app_user_all ON public.schedule_emergency_assignments;
CREATE POLICY app_user_all
  ON public.schedule_emergency_assignments
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_app_user()))
  WITH CHECK ((SELECT public.is_app_user()));

REVOKE ALL ON public.schedule_emergencies FROM anon;
REVOKE ALL ON public.schedule_emergency_assignments FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.schedule_emergencies TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.schedule_emergency_assignments TO authenticated;
GRANT ALL ON public.schedule_emergencies TO service_role;
GRANT ALL ON public.schedule_emergency_assignments TO service_role;

-- ------------------------------------------------------------
-- 4. 突発対応を始める
--    元の予定は読むだけ（行ロックは取るが、更新はしない）。
--    既に突発対応があれば、新しく作らずにその id を返す（連打・再送でも1件）。
--    お客様先の予定だけ。帰社済みの予定には作れない。
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_schedule_emergency(p_schedule_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_entry_type TEXT;
  v_returned_at TIMESTAMPTZ;
  v_id UUID;
BEGIN
  SELECT s.entry_type, s.returned_at
  INTO v_entry_type, v_returned_at
  FROM public.schedules AS s
  WHERE s.id = p_schedule_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'schedule not found: %', p_schedule_id USING ERRCODE = 'P0002';
  END IF;

  SELECT e.id INTO v_id
  FROM public.schedule_emergencies AS e
  WHERE e.schedule_id = p_schedule_id;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  IF v_entry_type <> 'visit' THEN
    RAISE EXCEPTION 'only visit schedules can have an emergency: %', p_schedule_id
      USING ERRCODE = '22023';
  END IF;

  IF v_returned_at IS NOT NULL THEN
    RAISE EXCEPTION 'schedule already returned: %', p_schedule_id USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.schedule_emergencies (schedule_id)
  VALUES (p_schedule_id)
  ON CONFLICT (schedule_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    -- 同時に別の画面から作られた場合
    SELECT e.id INTO v_id
    FROM public.schedule_emergencies AS e
    WHERE e.schedule_id = p_schedule_id;
    RETURN v_id;
  END IF;

  -- 担当者の初期値は元の予定の担当者（コピー。元の予定の割り当ては変更しない）
  INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
  SELECT v_id, a.member_id
  FROM public.schedule_assignments AS a
  WHERE a.schedule_id = p_schedule_id
  ON CONFLICT (emergency_id, member_id) DO NOTHING;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.start_schedule_emergency(UUID) IS
  '今日の配置: 突発対応を始める（元の予定は変更しない。既にあればその id を返す）';

-- ------------------------------------------------------------
-- 5. 内容と担当者を保存する
--    p_data に無いキーは既存の値を維持する。p_member_ids は担当者の全員分（空なら担当者なし）。
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_schedule_emergency(
  p_id UUID,
  p_data JSONB,
  p_member_ids UUID[]
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_id UUID;
  v_member_ids UUID[] := COALESCE(p_member_ids, ARRAY[]::UUID[]);
BEGIN
  UPDATE public.schedule_emergencies AS e
  SET
    customer_name = CASE WHEN p_data ? 'customer_name'
      THEN btrim(COALESCE(p_data->>'customer_name', '')) ELSE e.customer_name END,
    site_name = CASE WHEN p_data ? 'site_name'
      THEN btrim(COALESCE(p_data->>'site_name', '')) ELSE e.site_name END,
    equipment_name = CASE WHEN p_data ? 'equipment_name'
      THEN btrim(COALESCE(p_data->>'equipment_name', '')) ELSE e.equipment_name END,
    inspection_type = CASE WHEN p_data ? 'inspection_type'
      THEN btrim(COALESCE(p_data->>'inspection_type', '')) ELSE e.inspection_type END,
    notes = CASE WHEN p_data ? 'notes'
      THEN COALESCE(p_data->>'notes', '') ELSE e.notes END
  WHERE e.id = p_id
  RETURNING e.id INTO v_id;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.schedule_emergency_assignments
  WHERE emergency_id = v_id
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
  SELECT v_id, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (emergency_id, member_id) DO NOTHING;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) IS
  '今日の配置: 突発対応の内容と担当者を保存する（元の予定は変更しない）';

-- ------------------------------------------------------------
-- 6. 突発対応先からの帰社／取り消し
--    true: 未帰社なら DB の現在時刻を入れる（帰社済みなら最初の時刻を維持）。false: 未帰社に戻す。
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_schedule_emergency_returned(
  p_id UUID,
  p_returned BOOLEAN
)
RETURNS TABLE (id UUID, returned_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
BEGIN
  IF p_returned IS NULL THEN
    RAISE EXCEPTION 'p_returned is required' USING ERRCODE = '22004';
  END IF;

  RETURN QUERY
  UPDATE public.schedule_emergencies AS e
  SET returned_at = CASE
    WHEN p_returned THEN COALESCE(e.returned_at, NOW())
    ELSE NULL
  END
  WHERE e.id = p_id
  RETURNING e.id, e.returned_at;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) IS
  '今日の配置: 突発対応先からの帰社状態を設定する（元の予定の returned_at は変更しない）';

-- ------------------------------------------------------------
-- 7. 突発対応を取り消す（突発対応と担当者の行だけ削除。元の予定は変更しない）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_schedule_emergency(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_id UUID;
BEGIN
  DELETE FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  RETURNING e.id INTO v_id;

  RETURN v_id IS NOT NULL;
END;
$$;

COMMENT ON FUNCTION public.cancel_schedule_emergency(UUID) IS
  '今日の配置: 突発対応を取り消す（突発対応の行だけ削除。元の予定は変更しない）';

REVOKE ALL ON FUNCTION public.start_schedule_emergency(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_schedule_emergency(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.start_schedule_emergency(UUID) FROM anon;
REVOKE ALL ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) FROM anon;
REVOKE ALL ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) FROM anon;
REVOKE ALL ON FUNCTION public.cancel_schedule_emergency(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.start_schedule_emergency(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_schedule_emergency(UUID) TO authenticated, service_role;

COMMIT;

DO $$
BEGIN
  RAISE NOTICE '突発対応（schedule_emergencies・schedule_emergency_assignments と RPC 4つ）を追加しました。既存の予定は変更していません。';
END $$;

NOTIFY pgrst, 'reload schema';
