-- ============================================================
-- スケジュール: 帰社確認（returned_at）を追加
--
-- schedules.returned_at:
--   NULL      = 未帰社
--   日時あり  = 帰社済み（最初に帰社済みにした DB 側の時刻）
--   予定 1 件単位。お客様先（entry_type = 'visit'）だけが帰社済みになれる。
--
-- 変更内容:
--   1. schedules.returned_at を追加（既存行は NULL）
--   2. visit 以外は returned_at を持てない CHECK 制約
--   3. 帰社状態だけを変更する RPC set_schedule_returned を追加
--   4. save_schedule（017 版）を更新:
--        - 予定の日付を変えたら returned_at を NULL に戻す
--        - visit 以外（事務所・休み）に変えたら returned_at を NULL に戻す
--        - それ以外（同じ日付のままの編集・担当者変更など）は returned_at を維持
--      017 の site_name 後方互換（キーが無ければ既存値を維持）はそのまま。
--
-- schedule_members / schedule_assignments / 在庫系テーブル・RPC は変更しない。
-- 実行: Supabase SQL Editor（017 の後）。再実行しても安全。
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedules' AND column_name = 'site_name'
  ) THEN
    RAISE EXCEPTION 'schedules.site_name が見つかりません。先に 016 / 017 を適用してください。';
  END IF;
END $$;

BEGIN;

-- ------------------------------------------------------------
-- 1. 帰社日時
-- ------------------------------------------------------------
ALTER TABLE schedules
  ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ NULL;

COMMENT ON COLUMN schedules.returned_at IS
  '帰社日時（NULL=未帰社）。お客様先の予定だけ。日付変更・事務所/休みへの変更で NULL に戻る';

-- ------------------------------------------------------------
-- 2. お客様先以外は帰社済みにできない
-- ------------------------------------------------------------
ALTER TABLE schedules
  DROP CONSTRAINT IF EXISTS schedules_returned_only_visit;
ALTER TABLE schedules
  ADD CONSTRAINT schedules_returned_only_visit
    CHECK (entry_type = 'visit' OR returned_at IS NULL);

-- ------------------------------------------------------------
-- 3. 帰社状態だけを変更する
--
-- p_returned = true  : 未帰社なら DB の現在時刻を入れる。帰社済みなら最初の時刻を維持。
-- p_returned = false : NULL（未帰社）に戻す。
-- 予定が無い場合・お客様先以外の場合はエラー（save_schedule と同じくエラーで知らせる）。
-- 戻り値: 実際に保存された id と returned_at（1 行）。
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_schedule_returned(
  p_schedule_id UUID,
  p_returned BOOLEAN
)
RETURNS TABLE (id UUID, returned_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_entry_type TEXT;
BEGIN
  IF p_returned IS NULL THEN
    RAISE EXCEPTION 'p_returned is required' USING ERRCODE = '22004';
  END IF;

  SELECT s.entry_type INTO v_entry_type
  FROM schedules AS s
  WHERE s.id = p_schedule_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'schedule not found: %', p_schedule_id USING ERRCODE = 'P0002';
  END IF;

  IF v_entry_type <> 'visit' THEN
    RAISE EXCEPTION 'only visit schedules can be marked as returned: %', p_schedule_id
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  UPDATE schedules AS s
  SET returned_at = CASE
    WHEN p_returned THEN COALESCE(s.returned_at, NOW())
    ELSE NULL
  END
  WHERE s.id = p_schedule_id
  RETURNING s.id, s.returned_at;
END;
$$;

COMMENT ON FUNCTION set_schedule_returned(UUID, BOOLEAN) IS
  'スケジュール画面用: お客様先の予定の帰社状態（returned_at）だけを設定する';

REVOKE ALL ON FUNCTION set_schedule_returned(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_schedule_returned(UUID, BOOLEAN) TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 4. 予定＋担当者をまとめて保存（017 版に returned_at の扱いを追加）
--
-- 017 からの変更点は UPDATE の returned_at の 1 項目だけ。
-- 新規は returned_at を指定しない（既定の NULL = 未帰社）。
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION save_schedule(
  p_id UUID,
  p_schedule JSONB,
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
  IF p_id IS NULL THEN
    INSERT INTO schedules (
      schedule_date,
      entry_type,
      customer_name,
      site_name,
      equipment_name,
      inspection_type,
      start_time,
      end_time,
      notes,
      source_type,
      source_id
    )
    VALUES (
      (p_schedule->>'schedule_date')::DATE,
      COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit'),
      btrim(COALESCE(p_schedule->>'customer_name', '')),
      btrim(COALESCE(p_schedule->>'site_name', '')),
      btrim(COALESCE(p_schedule->>'equipment_name', '')),
      btrim(COALESCE(p_schedule->>'inspection_type', '')),
      NULLIF(p_schedule->>'start_time', '')::TIME,
      NULLIF(p_schedule->>'end_time', '')::TIME,
      COALESCE(p_schedule->>'notes', ''),
      'manual',
      NULL
    )
    RETURNING id INTO v_id;
  ELSE
    UPDATE schedules
    SET
      schedule_date = (p_schedule->>'schedule_date')::DATE,
      entry_type = COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit'),
      customer_name = btrim(COALESCE(p_schedule->>'customer_name', '')),
      site_name = CASE
        WHEN p_schedule ? 'site_name'
          THEN btrim(COALESCE(p_schedule->>'site_name', ''))
        ELSE site_name
      END,
      equipment_name = btrim(COALESCE(p_schedule->>'equipment_name', '')),
      inspection_type = btrim(COALESCE(p_schedule->>'inspection_type', '')),
      start_time = NULLIF(p_schedule->>'start_time', '')::TIME,
      end_time = NULLIF(p_schedule->>'end_time', '')::TIME,
      notes = COALESCE(p_schedule->>'notes', ''),
      -- 右辺の schedule_date / returned_at は更新前の値
      returned_at = CASE
        WHEN schedule_date IS DISTINCT FROM (p_schedule->>'schedule_date')::DATE THEN NULL
        WHEN COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit') <> 'visit' THEN NULL
        ELSE returned_at
      END
    WHERE id = p_id
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
      RAISE EXCEPTION 'schedule not found: %', p_id USING ERRCODE = 'P0002';
    END IF;
  END IF;

  DELETE FROM schedule_assignments
  WHERE schedule_id = v_id
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO schedule_assignments (schedule_id, member_id)
  SELECT v_id, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (schedule_id, member_id) DO NOTHING;

  RETURN v_id;
END;
$$;

COMMIT;

DO $$
BEGIN
  RAISE NOTICE 'schedules.returned_at（帰社確認）と set_schedule_returned を追加し、save_schedule を更新しました。';
END $$;

NOTIFY pgrst, 'reload schema';
