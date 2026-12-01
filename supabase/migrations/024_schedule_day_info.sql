-- ============================================================
-- 024: 休み希望・日付ごとの備考・検定／研修（月間予定・今日の配置）
--
-- 追加するもの:
--   1. schedule_day_off_requests   休み希望（日付 × 社員。予定とは独立。休みの予定とは別に持つ）
--   2. schedule_day_notes          日付ごとの共通備考（車検・使用不可のトラック・社内行事など。個別の予定の備考とは別）
--   3. schedules.entry_type の許可値に 'exam'（検定）と 'training'（研修）を追加
--        今日の配置の「検定」「研修」の専用欄。事務所・休みと同じ札として、社員を複数人割り当てる。
--        制約の差し替えだけで、既存の予定の行・列・データは変更しない。
--   4. RPC（すべて SECURITY INVOKER。テーブル側の RLS がそのまま効く）
--        save_day_off_requests(p_date, p_member_ids)   その日の休み希望者を全員分まとめて保存（空 = 全員削除）
--        save_schedule_day_note(p_date, p_note)        その日の備考を保存（空 = 削除）
--
-- 休み希望と「休み」の予定の関係:
--   休み希望は schedules には一切書き込まない。今日の配置が「休み」欄に重ねて表示するだけ。
--   休み希望の変更・削除は、そのまま今日の配置に反映される。手動で登録した「休み」の予定は変更されない。
--
-- 編集権限・履歴:
--   今回は、ログイン済みで app_allowed_users に登録された利用者（is_app_user()）なら
--   登録・変更・削除ができる（管理者限定・承認制にはしない。既存の認証・RLS は緩めない）。
--   将来の権限・変更履歴に備え、誰がいつ登録・更新したか（created_by / updated_by）を記録しておく。
--
-- 変更しないもの:
--   schedules・schedule_assignments・schedule_members のデータ、016〜023 の RPC、在庫系テーブル・RPC。
--
-- 前提: 016（schedules）・019（is_app_user）が適用済みであること（017・018・020〜023 には依存しない）。
-- 戻す場合: supabase/rollback/024_rollback.sql
-- 実行: Supabase SQL Editor。再実行しても結果は同じ。
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.schedules') IS NULL THEN
    RAISE EXCEPTION '016（schedules）が未適用です。先に 016 を適用してください。';
  END IF;
  IF to_regclass('public.schedule_members') IS NULL THEN
    RAISE EXCEPTION '016（schedule_members）が未適用です。先に 016 を適用してください。';
  END IF;
  IF to_regprocedure('public.is_app_user()') IS NULL THEN
    RAISE EXCEPTION '019（is_app_user）が未適用です。先に 019 を適用してください。';
  END IF;
  IF to_regprocedure('public.schedule_set_updated_at()') IS NULL THEN
    RAISE EXCEPTION '016（schedule_set_updated_at）が見つかりません。先に 016 を適用してください。';
  END IF;
END $$;

BEGIN;

-- ------------------------------------------------------------
-- 1. 休み希望（日付 × 社員）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schedule_day_off_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_date DATE NOT NULL,
  member_id UUID NOT NULL
    REFERENCES public.schedule_members(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- 登録した利用者（将来の権限・履歴用。SQL Editor など未ログインからの登録は NULL）
  created_by UUID NULL DEFAULT auth.uid(),
  CONSTRAINT schedule_day_off_requests_unique UNIQUE (request_date, member_id)
);

COMMENT ON TABLE public.schedule_day_off_requests IS
  '休み希望（日付 × 社員）。schedules とは独立。今日の配置の「休み」欄に重ねて表示する（schedules へは書き込まない）';

CREATE INDEX IF NOT EXISTS idx_schedule_day_off_requests_member_id
  ON public.schedule_day_off_requests (member_id);

-- ------------------------------------------------------------
-- 2. 日付ごとの共通備考
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schedule_day_notes (
  note_date DATE PRIMARY KEY,
  note TEXT NOT NULL CHECK (btrim(note) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID NULL DEFAULT auth.uid(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID NULL DEFAULT auth.uid()
);

COMMENT ON TABLE public.schedule_day_notes IS
  '日付ごとの共通備考（車検・使用不可のトラック・社内行事など）。個別の予定の備考（schedules.notes）とは別';

DROP TRIGGER IF EXISTS schedule_day_notes_set_updated_at ON public.schedule_day_notes;
CREATE TRIGGER schedule_day_notes_set_updated_at
  BEFORE UPDATE ON public.schedule_day_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.schedule_set_updated_at();

-- ------------------------------------------------------------
-- 3. RLS（019・020・023 と同じ: ログイン済み かつ is_app_user() のみ。anon は不可）
-- ------------------------------------------------------------
ALTER TABLE public.schedule_day_off_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_day_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS app_user_all ON public.schedule_day_off_requests;
CREATE POLICY app_user_all
  ON public.schedule_day_off_requests
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_app_user()))
  WITH CHECK ((SELECT public.is_app_user()));

DROP POLICY IF EXISTS app_user_all ON public.schedule_day_notes;
CREATE POLICY app_user_all
  ON public.schedule_day_notes
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_app_user()))
  WITH CHECK ((SELECT public.is_app_user()));

REVOKE ALL ON public.schedule_day_off_requests FROM anon;
REVOKE ALL ON public.schedule_day_notes FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.schedule_day_off_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.schedule_day_notes TO authenticated;
GRANT ALL ON public.schedule_day_off_requests TO service_role;
GRANT ALL ON public.schedule_day_notes TO service_role;

-- ------------------------------------------------------------
-- 4. 予定の種類に 検定（exam）・研修（training）を追加
--    entry_type の許可値の CHECK だけを差し替える（データは変更しない。既存の行はすべて新しい制約を満たす）。
--    他の制約（visit のとき依頼者が必要・visit だけ帰社できる 等）には触れない。
-- ------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint AS c
    WHERE c.conrelid = 'public.schedules'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%entry_type%'
      AND pg_get_constraintdef(c.oid) LIKE '%office%'
  LOOP
    EXECUTE format('ALTER TABLE public.schedules DROP CONSTRAINT %I', r.conname);
  END LOOP;

  ALTER TABLE public.schedules
    ADD CONSTRAINT schedules_entry_type_check
    CHECK (entry_type IN ('visit', 'office', 'off', 'exam', 'training'));
END $$;

COMMENT ON COLUMN public.schedules.entry_type IS
  'visit=お客様先 / office=事務所 / off=休み / exam=検定 / training=研修';

-- ------------------------------------------------------------
-- 5. その日の休み希望者を、全員分まとめて保存する（空配列 = その日の休み希望をすべて削除）
--    既にいる人は作り直さない（登録者・登録日時を維持）。戻り値は保存後の人数。
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_day_off_requests(
  p_date DATE,
  p_member_ids UUID[]
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_member_ids UUID[] := COALESCE(p_member_ids, ARRAY[]::UUID[]);
  v_count INTEGER;
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'p_date is required' USING ERRCODE = '22004';
  END IF;

  DELETE FROM public.schedule_day_off_requests
  WHERE request_date = p_date
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO public.schedule_day_off_requests (request_date, member_id)
  SELECT p_date, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (request_date, member_id) DO NOTHING;

  SELECT count(*) INTO v_count
  FROM public.schedule_day_off_requests
  WHERE request_date = p_date;

  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.save_day_off_requests(DATE, UUID[]) IS
  '月間予定: その日の休み希望者を全員分保存する（空 = 全員削除）。schedules は変更しない';

-- ------------------------------------------------------------
-- 6. その日の共通備考を保存する（空白だけ = 削除）。戻り値: true = 保存 / false = 削除
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_schedule_day_note(
  p_date DATE,
  p_note TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_note TEXT := btrim(COALESCE(p_note, E' \n\r\t'), E' \n\r\t');
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'p_date is required' USING ERRCODE = '22004';
  END IF;

  IF v_note = '' THEN
    DELETE FROM public.schedule_day_notes WHERE note_date = p_date;
    RETURN FALSE;
  END IF;

  INSERT INTO public.schedule_day_notes (note_date, note)
  VALUES (p_date, v_note)
  ON CONFLICT (note_date) DO UPDATE
    SET note = EXCLUDED.note,
        updated_by = auth.uid();
  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.save_schedule_day_note(DATE, TEXT) IS
  '月間予定・今日の配置: 日付ごとの共通備考を保存する（空 = 削除）。個別の予定の備考とは別';

REVOKE ALL ON FUNCTION public.save_day_off_requests(DATE, UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_schedule_day_note(DATE, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_day_off_requests(DATE, UUID[]) FROM anon;
REVOKE ALL ON FUNCTION public.save_schedule_day_note(DATE, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.save_day_off_requests(DATE, UUID[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_schedule_day_note(DATE, TEXT) TO authenticated, service_role;

COMMIT;

DO $$
BEGIN
  RAISE NOTICE '休み希望（schedule_day_off_requests）・日付ごとの備考（schedule_day_notes）・検定／研修（entry_type）を追加しました。既存の予定のデータは変更していません。';
END $$;

NOTIFY pgrst, 'reload schema';
