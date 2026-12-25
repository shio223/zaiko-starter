-- 068 ロールバック。試運転（S）の CHECK と slip_mark を外す。
-- 既存の試運転データは変更しない。試運転（S）の行がある場合は、先に内容を確認すること。

BEGIN;

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_slip_mark_check;
ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS slip_mark;

ALTER TABLE public.service_records
  DROP CONSTRAINT IF EXISTS service_records_category_check;
ALTER TABLE public.service_records
  ADD CONSTRAINT service_records_category_check CHECK (
    category IN (
      '', '整備', '突発', '試運転', 'クレーム', 'ｸﾚｰﾑ', '巡回', '突発（S）', '納品', 'その他'
    )
  );

COMMIT;
