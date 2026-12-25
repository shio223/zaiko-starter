-- 065 戻し。履歴失敗と再送防止の追加分だけを外す。業務データと 064 の履歴本体は触らない。
BEGIN;

DROP FUNCTION IF EXISTS public.append_operation_log_details(UUID, JSONB, INTEGER);
DROP INDEX IF EXISTS public.operation_log_details_log_line_uidx;
DROP FUNCTION IF EXISTS public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB, INTEGER
);

-- 064 の insert_operation_log に戻す
CREATE OR REPLACE FUNCTION public.insert_operation_log(
  p_device_id UUID,
  p_device_name TEXT,
  p_extension_number TEXT,
  p_operator_name TEXT,
  p_operator_identified BOOLEAN,
  p_ownership_type TEXT,
  p_source TEXT,
  p_feature TEXT,
  p_action TEXT,
  p_target_id TEXT,
  p_target_name TEXT,
  p_before_data JSONB,
  p_after_data JSONB,
  p_correlation_id UUID,
  p_idempotency_key TEXT,
  p_actor_user_id UUID,
  p_summary TEXT,
  p_details JSONB DEFAULT '[]'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_existing UUID;
  v_detail JSONB;
  v_line INTEGER := 0;
BEGIN
  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    SELECT id INTO v_existing FROM public.operation_logs WHERE idempotency_key = p_idempotency_key;
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;
  INSERT INTO public.operation_logs (
    device_id, device_name, extension_number, operator_name, operator_identified,
    ownership_type, source, feature, action, target_id, target_name,
    before_data, after_data, correlation_id, idempotency_key, actor_user_id, summary, detail_count
  ) VALUES (
    p_device_id, COALESCE(p_device_name, ''), NULLIF(btrim(COALESCE(p_extension_number, '')), ''),
    NULLIF(btrim(COALESCE(p_operator_name, '')), ''), COALESCE(p_operator_identified, FALSE),
    NULLIF(btrim(COALESCE(p_ownership_type, '')), ''), p_source, p_feature, p_action,
    NULLIF(btrim(COALESCE(p_target_id, '')), ''), COALESCE(p_target_name, ''),
    p_before_data, p_after_data, COALESCE(p_correlation_id, gen_random_uuid()),
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), p_actor_user_id, COALESCE(p_summary, ''),
    COALESCE(jsonb_array_length(p_details), 0)
  ) RETURNING id INTO v_id;
  IF p_details IS NOT NULL AND jsonb_typeof(p_details) = 'array' THEN
    FOR v_detail IN SELECT value FROM jsonb_array_elements(p_details)
    LOOP
      v_line := v_line + 1;
      INSERT INTO public.operation_log_details (
        operation_log_id, line_no, target_id, target_name, action, before_data, after_data
      ) VALUES (
        v_id, v_line, NULLIF(btrim(COALESCE(v_detail->>'target_id', '')), ''),
        COALESCE(v_detail->>'target_name', ''), COALESCE(NULLIF(v_detail->>'action', ''), 'update'),
        v_detail->'before_data', v_detail->'after_data'
      );
    END LOOP;
  END IF;
  RETURN v_id;
EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_existing FROM public.operation_logs WHERE idempotency_key = p_idempotency_key;
    RETURN v_existing;
END;
$$;
GRANT EXECUTE ON FUNCTION public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB
) TO service_role;

DROP TABLE IF EXISTS public.business_request_keys;
DROP TABLE IF EXISTS public.operation_log_failures;

COMMIT;

NOTIFY pgrst, 'reload schema';
