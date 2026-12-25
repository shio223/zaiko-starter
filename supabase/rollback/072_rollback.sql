-- 072 ロールバック。設備名の手修正フラグだけ外す。設備名本文は残す。

BEGIN;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS facility_name_manual;

COMMENT ON COLUMN public.service_records.facility_name IS
  '設備名。カレンダー機器から同期する。サービス実績側では編集しない。Excel移行行は空欄。';

COMMIT;

NOTIFY pgrst, 'reload schema';
