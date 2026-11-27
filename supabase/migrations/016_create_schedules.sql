-- ============================================================
-- スケジュール管理（今日の配置 / 月間予定）
--
-- 在庫管理とは独立した新規テーブルのみを作成する。
-- products / inventory_transactions など既存テーブル・RPC は一切変更しない。
--
-- テーブル:
--   schedule_members      社員マスタ（担当者の選択肢）
--   schedules             予定 1件 = 1行（今日の配置・月間予定の両方で共用）
--   schedule_assignments  予定と担当者の関連（1予定に複数人）
--
-- schedules.entry_type:
--   visit  = お客様先（会社名必須）
--   office = 事務所
--   off    = 休み
--
-- schedules.source_type / source_id:
--   manual      = 画面から手動登録（source_id は NULL）
--   maintenance = 将来、保守管理システムから自動作成（source_id に保守側のID）
--   (source_type, source_id) は一意。保守側からの再同期は upsert で行う想定。
--
-- 実行: Supabase SQL Editor（015 の後）
-- ============================================================

-- ------------------------------------------------------------
-- 社員マスタ
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schedule_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  display_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE schedule_members IS
  'スケジュールの担当者（社員マスタ）。削除せず is_active=false で非表示にする';

CREATE INDEX IF NOT EXISTS idx_schedule_members_display_order
  ON schedule_members (display_order, name);

-- ------------------------------------------------------------
-- 予定
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_date DATE NOT NULL,
  entry_type TEXT NOT NULL DEFAULT 'visit'
    CHECK (entry_type IN ('visit', 'office', 'off')),
  customer_name TEXT NOT NULL DEFAULT '',
  equipment_name TEXT NOT NULL DEFAULT '',
  inspection_type TEXT NOT NULL DEFAULT '',
  start_time TIME NULL,
  end_time TIME NULL,
  notes TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'manual'
    CHECK (source_type IN ('manual', 'maintenance')),
  source_id TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT schedules_visit_requires_customer
    CHECK (entry_type <> 'visit' OR btrim(customer_name) <> ''),
  CONSTRAINT schedules_time_order
    CHECK (start_time IS NULL OR end_time IS NULL OR end_time >= start_time),
  CONSTRAINT schedules_source_id_consistency
    CHECK (
      (source_type = 'manual' AND source_id IS NULL)
      OR (source_type <> 'manual' AND source_id IS NOT NULL AND btrim(source_id) <> '')
    )
);

COMMENT ON TABLE schedules IS
  '予定。1行から「今日の配置」と「月間予定」の両方を表示する';
COMMENT ON COLUMN schedules.entry_type IS
  'visit=お客様先 / office=事務所 / off=休み';
COMMENT ON COLUMN schedules.inspection_type IS
  '点検区分（例: 1年点検 / 2年点検 / 3年点検）。自由入力';
COMMENT ON COLUMN schedules.source_type IS
  'manual=手動登録 / maintenance=保守管理システム由来（将来）';
COMMENT ON COLUMN schedules.source_id IS
  '生成元のID（保守管理システム側の点検予定IDなど）。manual は NULL';

CREATE INDEX IF NOT EXISTS idx_schedules_schedule_date
  ON schedules (schedule_date);

CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_source_unique
  ON schedules (source_type, source_id)
  WHERE source_id IS NOT NULL;

-- ------------------------------------------------------------
-- 予定と担当者の関連
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schedule_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id UUID NOT NULL
    REFERENCES schedules(id) ON DELETE CASCADE,
  member_id UUID NOT NULL
    REFERENCES schedule_members(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT schedule_assignments_unique UNIQUE (schedule_id, member_id)
);

COMMENT ON TABLE schedule_assignments IS
  '予定の担当者（複数人）。担当者名を文字列連結で保存しないための関連テーブル';

CREATE INDEX IF NOT EXISTS idx_schedule_assignments_member_id
  ON schedule_assignments (member_id);

-- ------------------------------------------------------------
-- updated_at 自動更新（既存の zaiko_web_* 関数とは別名）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION schedule_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS schedule_members_set_updated_at ON schedule_members;
CREATE TRIGGER schedule_members_set_updated_at
  BEFORE UPDATE ON schedule_members
  FOR EACH ROW
  EXECUTE FUNCTION schedule_set_updated_at();

DROP TRIGGER IF EXISTS schedules_set_updated_at ON schedules;
CREATE TRIGGER schedules_set_updated_at
  BEFORE UPDATE ON schedules
  FOR EACH ROW
  EXECUTE FUNCTION schedule_set_updated_at();

-- ------------------------------------------------------------
-- 予定＋担当者をまとめて保存（1トランザクション）
--
-- p_id が NULL なら新規（source_type='manual'）、指定時は更新。
-- 更新時も source_type / source_id は変更しない。
-- p_member_ids に含まれない担当者は外し、新しい担当者は追加する。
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

COMMENT ON FUNCTION save_schedule(UUID, JSONB, UUID[]) IS
  'スケジュール画面用: 予定と担当者を1トランザクションで保存する';

-- ------------------------------------------------------------
-- RLS / 権限
-- ログイン機能が無いため、棚番マスタ（004）と同じく anon から読み書き可能。
-- 在庫系テーブルへの権限には一切触れない。
-- ------------------------------------------------------------
ALTER TABLE schedule_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "schedule_members_allow_all" ON schedule_members;
CREATE POLICY "schedule_members_allow_all" ON schedule_members
  FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "schedules_allow_all" ON schedules;
CREATE POLICY "schedules_allow_all" ON schedules
  FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "schedule_assignments_allow_all" ON schedule_assignments;
CREATE POLICY "schedule_assignments_allow_all" ON schedule_assignments
  FOR ALL USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE schedule_members TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE schedules TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE schedule_assignments TO anon, authenticated;
GRANT ALL ON TABLE schedule_members TO service_role;
GRANT ALL ON TABLE schedules TO service_role;
GRANT ALL ON TABLE schedule_assignments TO service_role;

REVOKE ALL ON FUNCTION save_schedule(UUID, JSONB, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_schedule(UUID, JSONB, UUID[]) TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 社員マスタの初期データはリポジトリに含めない（公開リポジトリのため）。
-- 社員は画面「社員マスタ」から登録する。
-- ------------------------------------------------------------

DO $$
BEGIN
  RAISE NOTICE 'schedule_members / schedules / schedule_assignments を作成しました。';
END $$;

NOTIFY pgrst, 'reload schema';
