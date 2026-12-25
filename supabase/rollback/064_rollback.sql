-- 064 戻し。操作履歴テーブルと関数だけを外す。業務データは触らない。
BEGIN;

DROP FUNCTION IF EXISTS public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB
);
DROP TRIGGER IF EXISTS operation_log_details_no_update ON public.operation_log_details;
DROP TRIGGER IF EXISTS operation_logs_no_update ON public.operation_logs;
DROP FUNCTION IF EXISTS public.operation_logs_forbid_mutate();
DROP TABLE IF EXISTS public.operation_log_details;
DROP TABLE IF EXISTS public.operation_logs;

COMMIT;

NOTIFY pgrst, 'reload schema';
