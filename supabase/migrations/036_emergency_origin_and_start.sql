-- ============================================================
-- 036: 突発対応に origin / started_at / status を追加し、状態・取消を整理する
--
-- 追加:
--   schedule_emergencies.origin      text NOT NULL
--     'from_schedule' | 'standalone' | 'unknown'
--   schedule_emergencies.started_at  timestamptz NULL
--     実対応開始時刻（分かるときだけ）。不明なら NULL のまま（偽の時刻を入れない）
--   schedule_emergencies.received_at  timestamptz NOT NULL
--     受付日時。作成時のみ設定。編集・担当変更・繰り越し表示では変えない
--   schedule_emergencies.status      text NOT NULL
--     'not_started'（未対応）| 'in_progress'（対応中）| 'returned'（帰社済）
--
-- 重要:
--   origin と status は別概念。origin で対応中判定をしない。
--   既存データ: origin=unknown / started_at は触らない /
--     received_at = created_at（実際の登録時刻。偽の開始時刻ではない）
--     未帰社→status=in_progress、帰社済→status=returned
--   start: 有効な現場担当のみ引き継ぎ。0人なら status=not_started（新アプリは担当選択必須）
--   帰社取消: status=returned のときだけ in_progress に戻す（未対応は変えない）
--
-- 保存元（standalone）:
--   編集の正は schedule_emergencies。save / create 時に土台 schedules へ
--   会社名・現場・機器・作業・備考・case_owner・担当を同期する。
--   from_schedule / unknown では元予定の内容・case_owner を上書きしない。
--
-- RPC（EXECUTE は service_role のみ / PUBLIC・anon・authenticated 禁止）:
--   start_schedule_emergency
--   create_standalone_emergency
--   begin_schedule_emergency
--   unbegin_schedule_emergency
--   save_schedule_emergency
--   set_schedule_emergency_returned
--   cancel_schedule_emergency
--
-- standalone 取消: 当該 schedule_id の土台1行のみ削除。
--   series_id がある場合は削除拒否。
-- from_schedule / unknown 取消: 突発行のみ。元予定は消さない。
--
-- 前提: 023・033 適用済み
-- 戻す: supabase/rollback/036_rollback.sql
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.schedule_emergencies') IS NULL THEN
    RAISE EXCEPTION '023（schedule_emergencies）が未適用です。先に 023 を適用してください。';
  END IF;
  IF to_regclass('public.schedules') IS NULL THEN
    RAISE EXCEPTION '016（schedules）が未適用です。';
  END IF;
END $$;

BEGIN;

-- ------------------------------------------------------------
-- 0. 担当者検証ヘルパー（現場作業担当のみ・有効・NULL不可）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_valid_field_member_ids(p_member_ids UUID[])
RETURNS UUID[]
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
AS $$
DECLARE
  v_raw UUID[] := COALESCE(p_member_ids, ARRAY[]::UUID[]);
  v_ids UUID[];
  v_null_count INT;
  v_invalid UUID[];
  v_office TEXT[] := ARRAY['衣笠', '蔵元', '深澤', '塩田'];
BEGIN
  SELECT COUNT(*)::INT INTO v_null_count
  FROM unnest(v_raw) AS x(id)
  WHERE x.id IS NULL;

  IF v_null_count > 0 THEN
    RAISE EXCEPTION 'member_ids must not contain NULL' USING ERRCODE = '22004';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT x.id), ARRAY[]::UUID[])
  INTO v_ids
  FROM unnest(v_raw) AS x(id);

  IF cardinality(v_ids) = 0 THEN
    RETURN v_ids;
  END IF;

  SELECT COALESCE(array_agg(x.id), ARRAY[]::UUID[])
  INTO v_invalid
  FROM unnest(v_ids) AS x(id)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.schedule_members AS m
    WHERE m.id = x.id
      AND m.is_active = TRUE
      AND btrim(m.name) <> ALL (v_office)
  );

  IF cardinality(v_invalid) > 0 THEN
    RAISE EXCEPTION
      'invalid or non-field member_ids: %',
      v_invalid
      USING ERRCODE = '22023';
  END IF;

  RETURN v_ids;
END;
$$;

COMMENT ON FUNCTION public.assert_valid_field_member_ids(UUID[]) IS
  '036: 突発の現場担当ID検証（NULL不可・存在・is_active・事務所勤務名除外）';

-- ------------------------------------------------------------
-- 1. 列追加
-- ------------------------------------------------------------
ALTER TABLE public.schedule_emergencies
  ADD COLUMN IF NOT EXISTS origin TEXT,
  ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status TEXT;

COMMENT ON COLUMN public.schedule_emergencies.origin IS
  '突発の由来: from_schedule=既存予定から / standalone=＋その他 / unknown=036以前（推定しない）。対応ステータスではない';
COMMENT ON COLUMN public.schedule_emergencies.started_at IS
  '対応開始の実時刻（分かるときのみ）。NULL=未開始、または開始時刻不明。created_at/returned_at のコピーはしない';
COMMENT ON COLUMN public.schedule_emergencies.received_at IS
  '受付日時。作成時のみ設定。編集・担当変更・繰り越し表示では変更しない';
COMMENT ON COLUMN public.schedule_emergencies.status IS
  '対応ステータス: not_started=未対応 / in_progress=対応中 / returned=帰社済。origin とは独立';

-- 既存行: origin は安全側 unknown。started_at は触らない。
-- received_at は実登録時刻（created_at）を用いる。
-- ステータスは returned_at のみから決定（当時の画面は未帰社=対応中）
UPDATE public.schedule_emergencies
SET
  origin = COALESCE(origin, 'unknown'),
  received_at = COALESCE(received_at, created_at, NOW()),
  status = CASE
    WHEN returned_at IS NOT NULL THEN 'returned'
    ELSE 'in_progress'
  END
WHERE origin IS NULL OR status IS NULL OR received_at IS NULL;

ALTER TABLE public.schedule_emergencies
  ALTER COLUMN origin SET DEFAULT 'unknown',
  ALTER COLUMN origin SET NOT NULL,
  ALTER COLUMN received_at SET DEFAULT NOW(),
  ALTER COLUMN received_at SET NOT NULL,
  ALTER COLUMN status SET DEFAULT 'not_started',
  ALTER COLUMN status SET NOT NULL;

ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_origin_check;
ALTER TABLE public.schedule_emergencies
  ADD CONSTRAINT schedule_emergencies_origin_check
  CHECK (origin IN ('from_schedule', 'standalone', 'unknown'));

ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_status_check;
ALTER TABLE public.schedule_emergencies
  ADD CONSTRAINT schedule_emergencies_status_check
  CHECK (status IN ('not_started', 'in_progress', 'returned'));

-- status と returned_at / started_at の整合（開始時刻不明の in_progress は許容）
ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_status_returned_check;
ALTER TABLE public.schedule_emergencies
  ADD CONSTRAINT schedule_emergencies_status_returned_check
  CHECK (
    (status = 'returned' AND returned_at IS NOT NULL)
    OR (status <> 'returned' AND returned_at IS NULL)
  );

ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_status_not_started_check;
ALTER TABLE public.schedule_emergencies
  ADD CONSTRAINT schedule_emergencies_status_not_started_check
  CHECK (
    status <> 'not_started'
    OR (started_at IS NULL AND returned_at IS NULL)
  );

ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_started_returned_check;
ALTER TABLE public.schedule_emergencies
  ADD CONSTRAINT schedule_emergencies_started_returned_check
  CHECK (
    returned_at IS NULL
    OR started_at IS NULL
    OR started_at <= returned_at
  );

-- 旧制約名が残っていれば除去（status ベースへ移行）
ALTER TABLE public.schedule_emergencies
  DROP CONSTRAINT IF EXISTS schedule_emergencies_return_requires_start_check;

-- ------------------------------------------------------------
-- 1b. 旧アプリの returned_at 直接 UPDATE でも status を合わせる
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_schedule_emergencies_sync_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.returned_at IS NOT NULL AND (OLD.returned_at IS DISTINCT FROM NEW.returned_at) THEN
      NEW.status := 'returned';
    ELSIF NEW.returned_at IS NULL
      AND OLD.returned_at IS NOT NULL
      AND NEW.status = 'returned' THEN
      NEW.status := 'in_progress';
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.returned_at IS NOT NULL THEN
      NEW.status := 'returned';
    ELSIF NEW.status IS NULL THEN
      NEW.status := 'not_started';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_schedule_emergencies_sync_status ON public.schedule_emergencies;
CREATE TRIGGER trg_schedule_emergencies_sync_status
  BEFORE INSERT OR UPDATE OF returned_at, status
  ON public.schedule_emergencies
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_schedule_emergencies_sync_status();

-- ------------------------------------------------------------
-- 1c. standalone 土台同期（編集の正 = schedule_emergencies）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_standalone_schedule_from_emergency(p_emergency_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_schedule_id UUID;
  v_origin TEXT;
  v_customer TEXT;
  v_site TEXT;
  v_equipment TEXT;
  v_inspection TEXT;
  v_notes TEXT;
BEGIN
  SELECT
    e.schedule_id,
    e.origin,
    e.customer_name,
    e.site_name,
    e.equipment_name,
    e.inspection_type,
    e.notes
  INTO
    v_schedule_id,
    v_origin,
    v_customer,
    v_site,
    v_equipment,
    v_inspection,
    v_notes
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_emergency_id;

  IF v_schedule_id IS NULL OR v_origin <> 'standalone' THEN
    RETURN;
  END IF;

  UPDATE public.schedules AS s
  SET
    customer_name = COALESCE(v_customer, ''),
    site_name = COALESCE(NULLIF(btrim(COALESCE(v_site, '')), ''), '突発'),
    equipment_name = COALESCE(v_equipment, ''),
    inspection_type = COALESCE(v_inspection, ''),
    notes = COALESCE(v_notes, ''),
    updated_at = NOW()
  WHERE s.id = v_schedule_id;

  -- 担当も土台へ同期（月間・閲覧で一致）
  DELETE FROM public.schedule_assignments
  WHERE schedule_id = v_schedule_id
    AND member_id NOT IN (
      SELECT a.member_id
      FROM public.schedule_emergency_assignments AS a
      WHERE a.emergency_id = p_emergency_id
    );

  INSERT INTO public.schedule_assignments (schedule_id, member_id)
  SELECT v_schedule_id, a.member_id
  FROM public.schedule_emergency_assignments AS a
  WHERE a.emergency_id = p_emergency_id
  ON CONFLICT (schedule_id, member_id) DO NOTHING;
END;
$$;

COMMENT ON FUNCTION public.sync_standalone_schedule_from_emergency(UUID) IS
  '036: standalone のみ、突発の内容・担当を土台 schedules へ同期（from_schedule/unknown は触らない）';

-- ------------------------------------------------------------
-- 2. 既存予定から突発を始める（origin=from_schedule）
--    有効な現場担当のみ引き継ぎ。
--    ≥1人 → status=in_progress + started_at=now()
--    0人 → status=not_started（新アプリは担当選択→begin 必須）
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
  v_member_ids UUID[];
  v_member_count INT;
  v_office TEXT[] := ARRAY['衣笠', '蔵元', '深澤', '塩田'];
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

  -- 有効な現場担当のみ（無効・事務所勤務・不存在は引き継がない）
  SELECT COALESCE(array_agg(DISTINCT a.member_id), ARRAY[]::UUID[])
  INTO v_member_ids
  FROM public.schedule_assignments AS a
  JOIN public.schedule_members AS m ON m.id = a.member_id
  WHERE a.schedule_id = p_schedule_id
    AND m.is_active = TRUE
    AND btrim(m.name) <> ALL (v_office);

  v_member_ids := public.assert_valid_field_member_ids(v_member_ids);
  v_member_count := COALESCE(cardinality(v_member_ids), 0);

  INSERT INTO public.schedule_emergencies (
    schedule_id, origin, status, started_at, received_at
  )
  VALUES (
    p_schedule_id,
    'from_schedule',
    CASE WHEN v_member_count >= 1 THEN 'in_progress' ELSE 'not_started' END,
    CASE WHEN v_member_count >= 1 THEN NOW() ELSE NULL END,
    NOW()
  )
  ON CONFLICT (schedule_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT e.id INTO v_id
    FROM public.schedule_emergencies AS e
    WHERE e.schedule_id = p_schedule_id;
    RETURN v_id;
  END IF;

  IF v_member_count >= 1 THEN
    INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
    SELECT v_id, m.member_id
    FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
    ON CONFLICT (emergency_id, member_id) DO NOTHING;
  END IF;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.start_schedule_emergency(UUID) IS
  '036: 既存お客様先から突発。有効な現場担当のみ引き継ぎ。0人なら not_started（担当選択必須）';

-- ------------------------------------------------------------
-- 3. ＋その他からの突発を一括作成（土台予定＋突発）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_standalone_emergency(
  p_data JSONB DEFAULT '{}'::JSONB,
  p_member_ids UUID[] DEFAULT ARRAY[]::UUID[]
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_schedule_id UUID;
  v_emergency_id UUID;
  v_date DATE;
  v_member_ids UUID[];
  v_case_owner TEXT;
  v_customer TEXT;
  v_site TEXT;
  v_equipment TEXT;
  v_inspection TEXT;
  v_notes TEXT;
BEGIN
  v_member_ids := public.assert_valid_field_member_ids(p_member_ids);

  v_date := COALESCE(
    NULLIF(btrim(COALESCE(p_data->>'schedule_date', '')), '')::DATE,
    (timezone('Asia/Tokyo', now()))::DATE
  );

  v_customer := btrim(COALESCE(p_data->>'customer_name', ''));
  v_site := btrim(COALESCE(p_data->>'site_name', ''));
  v_equipment := btrim(COALESCE(p_data->>'equipment_name', ''));
  v_inspection := btrim(COALESCE(p_data->>'inspection_type', ''));
  v_notes := COALESCE(p_data->>'notes', '');

  v_case_owner := NULLIF(btrim(COALESCE(p_data->>'case_owner', '')), '');
  IF v_case_owner IS NOT NULL
     AND v_case_owner NOT IN ('衣笠', '蔵元', '深澤', '塩田') THEN
    RAISE EXCEPTION 'invalid case_owner: %', v_case_owner USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.schedules (
    schedule_date,
    entry_type,
    customer_name,
    site_name,
    equipment_name,
    inspection_type,
    notes,
    is_tentative,
    case_owner
  )
  VALUES (
    v_date,
    'visit',
    v_customer,
    COALESCE(NULLIF(v_site, ''), '突発'),
    v_equipment,
    v_inspection,
    v_notes,
    FALSE,
    v_case_owner
  )
  RETURNING id INTO v_schedule_id;

  INSERT INTO public.schedule_emergencies (
    schedule_id,
    origin,
    status,
    started_at,
    received_at,
    customer_name,
    site_name,
    equipment_name,
    inspection_type,
    notes
  )
  VALUES (
    v_schedule_id,
    'standalone',
    'not_started',
    NULL,
    NOW(),
    v_customer,
    v_site,
    v_equipment,
    v_inspection,
    v_notes
  )
  RETURNING id INTO v_emergency_id;

  IF cardinality(v_member_ids) > 0 THEN
    INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
    SELECT v_emergency_id, m.member_id
    FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
    ON CONFLICT (emergency_id, member_id) DO NOTHING;
  END IF;

  PERFORM public.sync_standalone_schedule_from_emergency(v_emergency_id);

  RETURN v_emergency_id;
END;
$$;

COMMENT ON FUNCTION public.create_standalone_emergency(JSONB, UUID[]) IS
  '036: ＋その他突発を土台と一括作成（origin=standalone, status=not_started。case_owner対応。seriesにしない）';

-- ------------------------------------------------------------
-- 4. 対応開始（担当者最低1人・検証あり）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.begin_schedule_emergency(
  p_id UUID,
  p_member_ids UUID[]
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_id UUID;
  v_status TEXT;
  v_member_ids UUID[];
BEGIN
  v_member_ids := public.assert_valid_field_member_ids(p_member_ids);

  IF cardinality(v_member_ids) < 1 THEN
    RAISE EXCEPTION 'at least one member is required to begin emergency'
      USING ERRCODE = '22023';
  END IF;

  SELECT e.id, e.status
  INTO v_id, v_status
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  FOR UPDATE;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;

  IF v_status = 'returned' THEN
    RAISE EXCEPTION 'emergency already returned: %', p_id USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.schedule_emergency_assignments
  WHERE emergency_id = v_id
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
  SELECT v_id, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (emergency_id, member_id) DO NOTHING;

  UPDATE public.schedule_emergencies
  SET
    status = 'in_progress',
    started_at = COALESCE(started_at, NOW())
  WHERE id = v_id;

  PERFORM public.sync_standalone_schedule_from_emergency(v_id);

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.begin_schedule_emergency(UUID, UUID[]) IS
  '036: 対応開始。担当≥1必須（有効な現場担当のみ）。status=in_progress。started_at 未設定なら NOW()';

-- ------------------------------------------------------------
-- 5. 対応開始の取り消し（未対応へ。担当は残す。帰社済は不可）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.unbegin_schedule_emergency(p_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_id UUID;
  v_status TEXT;
BEGIN
  SELECT e.id, e.status
  INTO v_id, v_status
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  FOR UPDATE;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;

  IF v_status = 'returned' THEN
    RAISE EXCEPTION 'unbegin not allowed after returned: %', p_id USING ERRCODE = '22023';
  END IF;

  UPDATE public.schedule_emergencies
  SET
    status = 'not_started',
    started_at = NULL
  WHERE id = v_id;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.unbegin_schedule_emergency(UUID) IS
  '036: 対応開始取消（status=not_started, started_at=NULL。担当は残す。origin は変えない）';

-- ------------------------------------------------------------
-- 6. 内容保存（対応中は担当≥1。standalone は土台同期）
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
  v_status TEXT;
  v_origin TEXT;
  v_schedule_id UUID;
  v_member_ids UUID[];
  v_case_owner TEXT;
BEGIN
  v_member_ids := public.assert_valid_field_member_ids(p_member_ids);

  SELECT e.id, e.status, e.origin, e.schedule_id
  INTO v_id, v_status, v_origin, v_schedule_id
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  FOR UPDATE;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;

  -- 対応中の担当変更でも最低1人
  IF v_status = 'in_progress' AND cardinality(v_member_ids) < 1 THEN
    RAISE EXCEPTION 'in-progress emergency requires at least one member'
      USING ERRCODE = '22023';
  END IF;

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
  WHERE e.id = p_id;

  DELETE FROM public.schedule_emergency_assignments
  WHERE emergency_id = v_id
    AND NOT (member_id = ANY (v_member_ids));

  INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
  SELECT v_id, m.member_id
  FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
  ON CONFLICT (emergency_id, member_id) DO NOTHING;

  -- standalone のみ case_owner を土台へ（from_schedule/unknown は元予定を守る）
  IF v_origin = 'standalone' AND p_data ? 'case_owner' THEN
    v_case_owner := NULLIF(btrim(COALESCE(p_data->>'case_owner', '')), '');
    IF v_case_owner IS NOT NULL
       AND v_case_owner NOT IN ('衣笠', '蔵元', '深澤', '塩田') THEN
      RAISE EXCEPTION 'invalid case_owner: %', v_case_owner USING ERRCODE = '22023';
    END IF;
    UPDATE public.schedules
    SET case_owner = v_case_owner, updated_at = NOW()
    WHERE id = v_schedule_id;
  END IF;

  PERFORM public.sync_standalone_schedule_from_emergency(v_id);

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) IS
  '036: 突発の内容・担当を保存。対応中は担当≥1。standalone は土台 schedules へ同期';

-- ------------------------------------------------------------
-- 7. 帰社 / 帰社取消（status ベース。started_at 必須にしない＝旧互換）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_schedule_emergency_returned(
  p_id UUID,
  p_returned BOOLEAN
)
RETURNS TABLE (id UUID, returned_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_status TEXT;
BEGIN
  IF p_returned IS NULL THEN
    RAISE EXCEPTION 'p_returned is required' USING ERRCODE = '22004';
  END IF;

  SELECT e.status INTO v_status
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002';
  END IF;

  -- 未対応のまま帰社は不可。対応中（開始時刻不明のレガシー含む）は可
  IF p_returned AND v_status = 'not_started' THEN
    RAISE EXCEPTION 'cannot return before begin: %', p_id USING ERRCODE = '22023';
  END IF;

  -- 帰社取消は帰社済のときだけ対応中へ戻す（未対応には触れない）
  IF NOT p_returned AND v_status <> 'returned' THEN
    RETURN QUERY
    SELECT e.id, e.returned_at
    FROM public.schedule_emergencies AS e
    WHERE e.id = p_id;
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.schedule_emergencies AS e
  SET
    returned_at = CASE
      WHEN p_returned THEN COALESCE(e.returned_at, NOW())
      ELSE NULL
    END,
    status = CASE
      WHEN p_returned THEN 'returned'
      ELSE 'in_progress'
    END
  WHERE e.id = p_id
  RETURNING e.id, e.returned_at;
END;
$$;

COMMENT ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) IS
  '036: 帰社／帰社取消。帰社取消は returned→in_progress のみ。未対応は変えない';

-- ------------------------------------------------------------
-- 8. 取消（origin 分岐 + series 保護）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_schedule_emergency(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_schedule_id UUID;
  v_origin TEXT;
  v_series_id UUID;
BEGIN
  SELECT e.schedule_id, e.origin
  INTO v_schedule_id, v_origin
  FROM public.schedule_emergencies AS e
  WHERE e.id = p_id
  FOR UPDATE;

  IF v_schedule_id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_origin = 'standalone' THEN
    SELECT s.series_id INTO v_series_id
    FROM public.schedules AS s
    WHERE s.id = v_schedule_id
    FOR UPDATE;

    IF v_series_id IS NOT NULL THEN
      RAISE EXCEPTION
        'refusing to delete standalone base schedule that belongs to a series: %',
        v_schedule_id
        USING ERRCODE = '22023';
    END IF;

    DELETE FROM public.schedule_emergencies WHERE id = p_id;
    DELETE FROM public.schedules WHERE id = v_schedule_id AND series_id IS NULL;
  ELSE
    DELETE FROM public.schedule_emergencies WHERE id = p_id;
  END IF;

  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.cancel_schedule_emergency(UUID) IS
  '036: 突発取消。standalone は series 無しの土台1行のみ削除。from_schedule/unknown は元予定維持';

-- ------------------------------------------------------------
-- 9. 権限: PUBLIC / anon / authenticated 禁止、service_role のみ
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.assert_valid_field_member_ids(UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_standalone_schedule_from_emergency(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_schedule_emergency(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_standalone_emergency(JSONB, UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_schedule_emergency(UUID, UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unbegin_schedule_emergency(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_schedule_emergency(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.assert_valid_field_member_ids(UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.sync_standalone_schedule_from_emergency(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.start_schedule_emergency(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_standalone_emergency(JSONB, UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_schedule_emergency(UUID, UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.unbegin_schedule_emergency(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_schedule_emergency(UUID, JSONB, UUID[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_schedule_emergency_returned(UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_schedule_emergency(UUID) TO service_role;

COMMIT;

DO $$
BEGIN
  RAISE NOTICE '036 applied: origin/status/started_at (no fake started_at; status≠origin)';
END $$;
