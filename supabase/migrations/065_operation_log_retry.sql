-- ============================================================
-- 065: 操作履歴の保存失敗保持と、業務再送の二重実行防止
--
-- 064 の後に適用する。064 は再適用しない。066〜069・071・072 は再適用しない。
--   ・履歴保存失敗を永続化し、再試行できるようにする
--   ・同一端末・管理者の同一 Idempotency-Key 再送は、成功済み結果を返す
--   ・pending / uncertain は時間経過だけでは削除・再実行しない
-- 戻す: supabase/rollback/065_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.operation_log_failures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempt_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  error_message TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NULL,
  payload JSONB NOT NULL,
  resolved_log_id UUID NULL,
  CONSTRAINT operation_log_failures_status_chk
    CHECK (status IN ('pending', 'resolved'))
);

CREATE UNIQUE INDEX IF NOT EXISTS operation_log_failures_idempotency_uidx
  ON public.operation_log_failures (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status = 'pending';

CREATE INDEX IF NOT EXISTS operation_log_failures_status_idx
  ON public.operation_log_failures (status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS operation_log_details_log_line_uidx
  ON public.operation_log_details (operation_log_id, line_no);

CREATE TABLE IF NOT EXISTS public.business_request_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  route TEXT NOT NULL,
  request_hash TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending',
  response_status INTEGER NULL,
  response_body JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT business_request_keys_actor_key_uidx UNIQUE (actor_scope, idempotency_key),
  CONSTRAINT business_request_keys_state_chk
    CHECK (state IN ('pending', 'done', 'uncertain'))
);

CREATE INDEX IF NOT EXISTS business_request_keys_state_idx
  ON public.business_request_keys (state, updated_at DESC);

COMMENT ON TABLE public.operation_log_failures IS
  '操作履歴の保存に失敗した内容。業務更新は止めず、再試行で履歴を補完する。';
COMMENT ON TABLE public.business_request_keys IS
  '通信再試行時の業務二重更新を防ぐ。端末・管理者ごとにキーを分け、成功済み応答を返す。pending と uncertain は時間経過だけでは消さない。';

-- 明細を分割保存しても、親の detail_count に全件数を残す
DROP FUNCTION IF EXISTS public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB
);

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
  p_details JSONB DEFAULT '[]'::jsonb,
  p_detail_count INTEGER DEFAULT NULL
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
    SELECT id INTO v_existing
    FROM public.operation_logs
    WHERE idempotency_key = p_idempotency_key;
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;

  INSERT INTO public.operation_logs (
    device_id, device_name, extension_number, operator_name, operator_identified,
    ownership_type, source, feature, action, target_id, target_name,
    before_data, after_data, correlation_id, idempotency_key, actor_user_id,
    summary, detail_count
  ) VALUES (
    p_device_id,
    COALESCE(p_device_name, ''),
    NULLIF(btrim(COALESCE(p_extension_number, '')), ''),
    NULLIF(btrim(COALESCE(p_operator_name, '')), ''),
    COALESCE(p_operator_identified, FALSE),
    NULLIF(btrim(COALESCE(p_ownership_type, '')), ''),
    p_source,
    p_feature,
    p_action,
    NULLIF(btrim(COALESCE(p_target_id, '')), ''),
    COALESCE(p_target_name, ''),
    p_before_data,
    p_after_data,
    COALESCE(p_correlation_id, gen_random_uuid()),
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''),
    p_actor_user_id,
    COALESCE(p_summary, ''),
    COALESCE(p_detail_count, jsonb_array_length(COALESCE(p_details, '[]'::jsonb)), 0)
  )
  RETURNING id INTO v_id;

  IF p_details IS NOT NULL AND jsonb_typeof(p_details) = 'array' THEN
    FOR v_detail IN SELECT value FROM jsonb_array_elements(p_details)
    LOOP
      v_line := v_line + 1;
      INSERT INTO public.operation_log_details (
        operation_log_id, line_no, target_id, target_name, action, before_data, after_data
      ) VALUES (
        v_id,
        v_line,
        NULLIF(btrim(COALESCE(v_detail->>'target_id', '')), ''),
        COALESCE(v_detail->>'target_name', ''),
        COALESCE(NULLIF(v_detail->>'action', ''), 'update'),
        v_detail->'before_data',
        v_detail->'after_data'
      );
    END LOOP;
  END IF;

  RETURN v_id;
EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_existing
    FROM public.operation_logs
    WHERE idempotency_key = p_idempotency_key;
    RETURN v_existing;
END;
$$;

CREATE OR REPLACE FUNCTION public.append_operation_log_details(
  p_log_id UUID,
  p_details JSONB,
  p_start_line INTEGER DEFAULT 0
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_detail JSONB;
  v_line INTEGER := COALESCE(p_start_line, 0);
BEGIN
  IF p_log_id IS NULL THEN
    RAISE EXCEPTION '履歴が指定されていません。';
  END IF;
  IF p_details IS NULL OR jsonb_typeof(p_details) <> 'array' THEN
    RETURN v_line;
  END IF;
  FOR v_detail IN SELECT value FROM jsonb_array_elements(p_details)
  LOOP
    v_line := v_line + 1;
    INSERT INTO public.operation_log_details (
      operation_log_id,
      line_no,
      target_id,
      target_name,
      action,
      before_data,
      after_data
    ) VALUES (
      p_log_id,
      v_line,
      NULLIF(btrim(COALESCE(v_detail->>'target_id', '')), ''),
      COALESCE(v_detail->>'target_name', ''),
      COALESCE(NULLIF(v_detail->>'action', ''), 'update'),
      v_detail->'before_data',
      v_detail->'after_data'
    )
    ON CONFLICT (operation_log_id, line_no) DO NOTHING;
  END LOOP;
  RETURN v_line;
END;
$$;

ALTER TABLE public.operation_log_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operation_log_failures FORCE ROW LEVEL SECURITY;
ALTER TABLE public.business_request_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_request_keys FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.operation_log_failures FROM PUBLIC;
REVOKE ALL ON TABLE public.operation_log_failures FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.operation_log_failures TO service_role;

REVOKE ALL ON TABLE public.business_request_keys FROM PUBLIC;
REVOKE ALL ON TABLE public.business_request_keys FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.business_request_keys TO service_role;

REVOKE ALL ON FUNCTION public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB, INTEGER
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB, INTEGER
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB, INTEGER
) TO service_role;

REVOKE ALL ON FUNCTION public.append_operation_log_details(UUID, JSONB, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.append_operation_log_details(UUID, JSONB, INTEGER) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_operation_log_details(UUID, JSONB, INTEGER) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
