-- ============================================================
-- 021: 紙スキャン（作業予定用紙の読み取り）の保存先
--
-- 目的:
--   紙スキャンで「確認・修正して登録した」結果と、元の写真・補正後の用紙画像を残す。
--   あとから「この予定は、どの用紙の、どの読み取り結果から登録したか」を確認できる。
--
-- この migration でやること:
--   1) テーブル public.paper_scans（読み取り結果・修正後の内容・登録先の予定）
--   2) 非公開の Storage バケット paper-scans（元の写真・補正後の用紙画像）
--   3) RLS / Storage ポリシー: ログイン済み かつ is_app_user() = true のみ
--
-- この migration でやらないこと:
--   既存テーブル・RPC・ポリシーの変更（016〜020 には触れない）
--
-- 前提: 019（is_app_user）が適用済みであること。016（schedules）が適用済みであること。
-- 画像の取り扱い:
--   バケットは非公開（public = false）。画面では署名付きURLで表示する想定。
--   1ファイル 5MB まで、JPEG / PNG のみ。
-- 戻す場合: supabase/rollback/021_rollback.sql
-- 実行: Supabase SQL Editor（再実行しても結果は同じ）
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.is_app_user()') IS NULL THEN
    RAISE EXCEPTION '019（is_app_user）が未適用です。先に 019 を適用してください。';
  END IF;
  IF to_regclass('public.schedules') IS NULL THEN
    RAISE EXCEPTION '016（schedules）が未適用です。先に 016 を適用してください。';
  END IF;
END $$;

-- ------------------------------------------------------------
-- 1) テーブル
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.paper_scans (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid DEFAULT auth.uid(),
  -- 同じ写真から読み取った用紙のグループ（写真1枚 = 1 batch）
  batch_id       uuid NOT NULL,
  -- 写真の中での順番（0 から。上→下、左→右）
  slip_index     integer NOT NULL DEFAULT 0 CHECK (slip_index >= 0),
  -- Storage 上のパス（bucket: paper-scans）。画像を保存できなかった場合は NULL
  original_path  text,
  slip_path      text,
  -- 使った文字認識（例: ppocr-v5-mobile）
  engine         text NOT NULL DEFAULT 'ppocr-v5-mobile',
  -- 読み取った直後の結果（修正前）と、確認・修正して登録した内容
  recognized     jsonb NOT NULL DEFAULT '{}'::jsonb,
  confirmed      jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 登録した予定（予定を削除しても履歴は残す）
  schedule_id    uuid REFERENCES public.schedules(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS paper_scans_batch_idx
  ON public.paper_scans (batch_id, slip_index);
CREATE INDEX IF NOT EXISTS paper_scans_schedule_idx
  ON public.paper_scans (schedule_id);
CREATE INDEX IF NOT EXISTS paper_scans_created_at_idx
  ON public.paper_scans (created_at DESC);

COMMENT ON TABLE public.paper_scans IS
  '紙スキャン（作業予定用紙）の読み取り結果と登録履歴。画像は Storage の paper-scans。';

ALTER TABLE public.paper_scans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS paper_scans_app_user_all ON public.paper_scans;
CREATE POLICY paper_scans_app_user_all
  ON public.paper_scans
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_app_user()))
  WITH CHECK ((SELECT public.is_app_user()));

REVOKE ALL ON public.paper_scans FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.paper_scans TO authenticated;
GRANT ALL ON public.paper_scans TO service_role;

-- ------------------------------------------------------------
-- 2) Storage バケット（非公開）
-- ------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'paper-scans',
  'paper-scans',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ------------------------------------------------------------
-- 3) Storage ポリシー（paper-scans バケットのみ。ログイン済み かつ is_app_user()）
-- ------------------------------------------------------------
DROP POLICY IF EXISTS paper_scans_objects_select ON storage.objects;
CREATE POLICY paper_scans_objects_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (bucket_id = 'paper-scans' AND (SELECT public.is_app_user()));

DROP POLICY IF EXISTS paper_scans_objects_insert ON storage.objects;
CREATE POLICY paper_scans_objects_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'paper-scans' AND (SELECT public.is_app_user()));

-- アプリは upsert（同じパスへの上書き）で保存するため、UPDATE も必要
DROP POLICY IF EXISTS paper_scans_objects_update ON storage.objects;
CREATE POLICY paper_scans_objects_update
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (bucket_id = 'paper-scans' AND (SELECT public.is_app_user()))
  WITH CHECK (bucket_id = 'paper-scans' AND (SELECT public.is_app_user()));

DROP POLICY IF EXISTS paper_scans_objects_delete ON storage.objects;
CREATE POLICY paper_scans_objects_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (bucket_id = 'paper-scans' AND (SELECT public.is_app_user()));

COMMIT;
