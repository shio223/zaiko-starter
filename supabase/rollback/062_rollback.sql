-- 062 ロールバック。削除メタデータと履歴表だけ外す。実績本文と予定本文は残す。

BEGIN;

DROP TABLE IF EXISTS public.service_record_deletions;

DROP INDEX IF EXISTS public.idx_schedules_deleted_at;

ALTER TABLE public.schedules
  DROP COLUMN IF EXISTS deleted_by;

ALTER TABLE public.schedules
  DROP COLUMN IF EXISTS deleted_at;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS deleted_snapshot;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS deleted_mode;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS deleted_by;

ALTER TABLE public.service_records
  DROP COLUMN IF EXISTS deleted_at;

COMMIT;
