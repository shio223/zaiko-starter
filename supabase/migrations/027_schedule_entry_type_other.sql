-- ============================================================
-- 027: schedules.entry_type に「その他」(other) を追加
--
-- 目的:
--   自由入力の予定区分（検定・研修・会議・健康診断など）を
--   entry_type = 'other' として保存できるようにする。
--   項目名は既存列 customer_name に保存する（新規列は作らない）。
--
-- 前提:
--   016・024（schedules / entry_type に exam・training）が適用済み。
--   026（社員マスタ追加）は本 migration と独立（適用済みでも未適用でも可）。
--
-- この migration でやること:
--   1) schedules_entry_type_check を差し替え、'other' を許可
--   2) other のとき customer_name（項目名）が空でない CHECK を追加
--
-- この migration でやらないこと:
--   既存データの削除・書き換え、exam/training の廃止、
--   端末認証・管理者権限・在庫系の変更
--
-- 戻す場合: supabase/rollback/027_rollback.sql
-- 実行: 本番は運用者が手動。再実行しても結果は同じ（冪等）。
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.schedules') IS NULL THEN
    RAISE EXCEPTION '016（schedules）が未適用です。先に 016 を適用してください。';
  END IF;
END $$;

-- entry_type の許可値 CHECK を差し替え
DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'schedules'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%entry_type%'
    AND pg_get_constraintdef(c.oid) LIKE '%office%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.schedules DROP CONSTRAINT %I', constraint_name);
  END IF;

  ALTER TABLE public.schedules
    ADD CONSTRAINT schedules_entry_type_check
    CHECK (entry_type IN ('visit', 'office', 'off', 'exam', 'training', 'other'));
END $$;

COMMENT ON COLUMN public.schedules.entry_type IS
  'visit=お客様先 / office=事務所 / off=休み / exam=検定 / training=研修 / other=その他（項目名は customer_name）';

-- other は項目名（customer_name）必須。既存の visit 必須制約はそのまま。
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'schedules'
      AND c.conname = 'schedules_other_title_required'
  ) THEN
    ALTER TABLE public.schedules DROP CONSTRAINT schedules_other_title_required;
  END IF;

  ALTER TABLE public.schedules
    ADD CONSTRAINT schedules_other_title_required
    CHECK (entry_type <> 'other' OR btrim(customer_name) <> '');
END $$;

COMMIT;
