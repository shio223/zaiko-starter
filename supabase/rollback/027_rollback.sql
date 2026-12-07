-- ============================================================
-- 027 ロールバック
--
-- 前提: entry_type = 'other' の行が残っていると CHECK 差し替えに失敗する。
--       参照を壊さないため、other 行がある場合は EXCEPTION で止める。
--
-- 削除するもの:
--   schedules_other_title_required
--   entry_type の 'other' 許可（024 相当の CHECK に戻す）
--
-- 削除しないもの:
--   既存の visit/office/off/exam/training データ、016〜026 の内容
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.schedules WHERE entry_type = 'other') THEN
    RAISE EXCEPTION
      'entry_type=other の予定が残っています。ロールバック前に削除または別区分へ変更してください。';
  END IF;
END $$;

ALTER TABLE public.schedules DROP CONSTRAINT IF EXISTS schedules_other_title_required;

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
    CHECK (entry_type IN ('visit', 'office', 'off', 'exam', 'training'));
END $$;

COMMENT ON COLUMN public.schedules.entry_type IS
  'visit=お客様先 / office=事務所 / off=休み / exam=検定 / training=研修';

COMMIT;
