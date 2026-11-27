-- ============================================================
-- スケジュール: 出頭先（site_name）を追加
--
-- 項目の意味:
--   customer_name   = 依頼者
--   site_name       = 出頭先（現場・実際に訪問する場所）  ← 今回追加
--   equipment_name  = 作業対象・機器・型番
--   inspection_type = 点検区分
--
-- 変更内容:
--   1. schedules.site_name を追加（既存行は ''。customer_name からのコピーはしない）
--   2. お客様先（visit）の必須ルールを
--      「依頼者が必須」→「依頼者か出頭先のどちらか一方以上が必須」に差し替え
--   3. save_schedule を site_name 対応に更新
--      更新時に p_schedule に site_name キーが無ければ、既存の site_name を維持する
--      （site_name を知らない古い画面から編集しても出頭先が消えない）
--
-- schedule_members / schedule_assignments / 在庫系テーブル・RPC / RLS・権限は変更しない。
-- save_schedule は引数の型が同じため、016 で付与した実行権限はそのまま引き継がれる。
--
-- 実行: Supabase SQL Editor（016 の後）。再実行しても安全。
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'schedules'
  ) THEN
    RAISE EXCEPTION 'schedules が見つかりません。先に 016_create_schedules.sql を適用してください。';
  END IF;
END $$;

BEGIN;

-- ------------------------------------------------------------
-- 1. 出頭先
-- ------------------------------------------------------------
ALTER TABLE schedules
  ADD COLUMN IF NOT EXISTS site_name TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN schedules.customer_name IS
  '依頼者';
COMMENT ON COLUMN schedules.site_name IS
  '出頭先（現場・実際に訪問する場所）';

-- ------------------------------------------------------------
-- 2. お客様先の必須ルール（条件がゆるくなる方向のため、既存行は必ず満たす）
-- ------------------------------------------------------------
ALTER TABLE schedules
  DROP CONSTRAINT IF EXISTS schedules_visit_requires_customer;
ALTER TABLE schedules
  DROP CONSTRAINT IF EXISTS schedules_visit_requires_customer_or_site;
ALTER TABLE schedules
  ADD CONSTRAINT schedules_visit_requires_customer_or_site
    CHECK (
      entry_type <> 'visit'
      OR btrim(customer_name) <> ''
      OR btrim(site_name) <> ''
    );

-- ------------------------------------------------------------
-- 3. 予定＋担当者をまとめて保存（016 の処理に site_name を追加）
--
-- p_id が NULL なら新規（source_type='manual'）。site_name が無ければ ''。
-- p_id 指定時は更新。p_schedule に site_name キーがある場合だけ出頭先を更新し、
-- キー自体が無い場合は現在の値を維持する。
-- source_type / source_id と担当者の扱いは 016 と同じ。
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
      notes = COALESCE(p_schedule->>'notes', '')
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
  RAISE NOTICE 'schedules.site_name（出頭先）を追加し、save_schedule を更新しました。';
END $$;

NOTIFY pgrst, 'reload schema';
