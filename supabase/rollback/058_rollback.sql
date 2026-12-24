-- 058 ロールバック。非表示にしたカレンダー由来行は active に戻さない。
-- 手修正フラグ列だけ外す。実績本文は変更しない。

BEGIN;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS work_content_manual;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS machine_number_manual;

COMMIT;
