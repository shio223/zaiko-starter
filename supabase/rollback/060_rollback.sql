-- 060 ロールバック。作業者手修正フラグ列だけ外す。実績本文は変更しない。

BEGIN;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS workers_manual;

COMMIT;
