-- ============================================================
-- 068: 区分「試運転（S）」と伝票番号の斜線・黄色
--
-- 067 の後に適用する。
--   ・区分 CHECK に 試運転（S） を追加する。既存の試運転データは変えない
--   ・slip_mark を追加する。'' / diagonal / yellow。伝票番号本文とは別
-- 戻す: supabase/rollback/068_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_category_check;
ALTER TABLE public.service_records
  ADD CONSTRAINT service_records_category_check CHECK (
    category IN (
      '', '整備', '突発', '試運転', '試運転（S）', 'クレーム', 'ｸﾚｰﾑ', '巡回', '突発（S）', '納品', 'その他'
    )
  );

ALTER TABLE public.service_records
  ADD COLUMN IF NOT EXISTS slip_mark TEXT NOT NULL DEFAULT '';

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_slip_mark_check;
ALTER TABLE public.service_records
  ADD CONSTRAINT service_records_slip_mark_check CHECK (
    slip_mark IN ('', 'diagonal', 'yellow')
  );

COMMENT ON COLUMN public.service_records.slip_mark IS
  '伝票番号セルの表示。diagonal=左上から右下の斜線、yellow=黄色背景。番号入力時は空へ戻す。';

COMMIT;

NOTIFY pgrst, 'reload schema';
