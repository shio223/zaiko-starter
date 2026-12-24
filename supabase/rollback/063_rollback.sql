-- 063 ロールバック。削除用関数だけ外す。実績本文と予定本文は残す。

BEGIN;

DROP FUNCTION IF EXISTS public.apply_service_record_delete(UUID, TEXT, TEXT, TEXT, JSONB, UUID, JSONB);

COMMIT;
