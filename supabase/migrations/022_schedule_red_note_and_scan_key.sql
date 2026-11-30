-- ============================================================
-- 022: 予定の赤文字メモ（red_note）と、紙スキャンからの二重登録防止（scan_key）
--
-- 変更内容:
--   1. schedules.red_note を追加（既存行は空文字）
--        紙の予定の赤文字（「3日目/3日」など）。通常の備考（notes）とは別に持つ。
--   2. schedules.scan_key を追加（既存行は NULL）＋ 一意インデックス（NULL は対象外）
--        紙スキャンの「用紙1枚」ごとに画面で作る ID。同じ用紙の再送・連打では
--        予定を1件しか作らない。別の用紙（同じ日・同じ会社の別の予定）は別の ID なので登録できる。
--   3. save_schedule（018 版）を更新: red_note の保存に対応
--        red_note のキーが無い呼び出し（古い画面）では、更新時に既存の値を維持する。
--        それ以外（site_name の後方互換・returned_at の扱い）は 018 と同じ。
--   4. 紙スキャン用の RPC save_scanned_schedule を追加
--        同じ scan_key の予定が既にあれば、新しく作らずにその予定の id を返す（was_created = false）。
--        無ければ save_schedule で新規登録し、scan_key を記録する（was_created = true）。
--        同じ scan_key の同時呼び出しは、トランザクション内のロックで順番に処理する。
--
-- 変更しないもの:
--   既存の予定のデータ（列の追加のみ。削除・書き換えはしない）、schedule_members、
--   schedule_assignments、在庫系テーブル・RPC、RLS ポリシー（schedules の既存ポリシーが新しい列にも効く）。
--
-- 前提: 016・017・018 が適用済みであること（019〜021 には依存しない）。
-- 戻す場合: supabase/rollback/022_rollback.sql
-- 実行: Supabase SQL Editor。再実行しても結果は同じ。
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedules' AND column_name = 'returned_at'
  ) THEN
    RAISE EXCEPTION 'schedules.returned_at が見つかりません。先に 016・017・018 を適用してください。';
  END IF;
END $$;

BEGIN;

-- ------------------------------------------------------------
-- 1. 赤文字メモ
-- ------------------------------------------------------------
ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS red_note TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.schedules.red_note IS
  '紙の予定の赤文字メモ（「3日目/3日」など）。通常の備考（notes）とは別。月間予定に赤で表示する';

-- ------------------------------------------------------------
-- 2. 紙スキャンの用紙ごとの ID（二重登録防止）
-- ------------------------------------------------------------
ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS scan_key UUID NULL;

CREATE UNIQUE INDEX IF NOT EXISTS schedules_scan_key_unique
  ON public.schedules (scan_key)
  WHERE scan_key IS NOT NULL;

COMMENT ON COLUMN public.schedules.scan_key IS
  '紙スキャンで登録した予定の、用紙1枚ごとの ID（同じ用紙の二重登録防止）。手入力の予定は NULL';

-- ------------------------------------------------------------
-- 3. 予定＋担当者をまとめて保存（018 版に red_note を追加）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_schedule(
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
      red_note,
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
      btrim(COALESCE(p_schedule->>'red_note', '')),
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
      red_note = CASE
        WHEN p_schedule ? 'red_note'
          THEN btrim(COALESCE(p_schedule->>'red_note', ''))
        ELSE red_note
      END,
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

-- ------------------------------------------------------------
-- 4. 紙スキャンからの登録（同じ用紙は1件だけ）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_scanned_schedule(
  p_scan_key UUID,
  p_schedule JSONB,
  p_member_ids UUID[]
)
RETURNS TABLE (saved_id UUID, was_created BOOLEAN)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF p_scan_key IS NULL THEN
    RAISE EXCEPTION 'p_scan_key is required' USING ERRCODE = '22023';
  END IF;

  -- 同じ用紙の同時送信（連打・再送）を、このトランザクションの終わりまで順番待ちにする
  PERFORM pg_advisory_xact_lock(hashtextextended('save_scanned_schedule:' || p_scan_key::TEXT, 0));

  SELECT s.id INTO v_id
  FROM schedules AS s
  WHERE s.scan_key = p_scan_key;

  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT v_id, FALSE;
    RETURN;
  END IF;

  v_id := public.save_schedule(NULL, p_schedule, p_member_ids);

  UPDATE schedules AS s
  SET scan_key = p_scan_key
  WHERE s.id = v_id;

  RETURN QUERY SELECT v_id, TRUE;
END;
$$;

COMMENT ON FUNCTION public.save_scanned_schedule(UUID, JSONB, UUID[]) IS
  '紙スキャン用: 用紙ごとの scan_key で二重登録を防いで予定を登録する（既にあればその id を返す）';

REVOKE ALL ON FUNCTION public.save_scanned_schedule(UUID, JSONB, UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_scanned_schedule(UUID, JSONB, UUID[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.save_scanned_schedule(UUID, JSONB, UUID[]) TO authenticated, service_role;

COMMIT;

DO $$
BEGIN
  RAISE NOTICE 'schedules.red_note・schedules.scan_key と save_scanned_schedule を追加し、save_schedule を更新しました。';
END $$;

NOTIFY pgrst, 'reload schema';
