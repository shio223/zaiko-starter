-- 069 ロールバック。サービス実績の設備名列を外す。
-- 既存の機械型式・機械番号・区分などの本文は変更しない。

BEGIN;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS facility_name;

COMMIT;

NOTIFY pgrst, 'reload schema';
