-- ============================================================
-- 064: システム共通の操作履歴
--
-- 072 の後に適用する。066〜069・071・072 は再適用しない。
-- 064 / 065 は本番未適用。業務テーブルは 072 時点のスキーマを前提にする。
--   ・操作当時の端末名・内線・操作者を残す（後から端末名が変わっても当時の値を表示）
--   ・閲覧・出力は管理者 API のみ。履歴の更新・削除は禁止
--   ・秘密情報・画像本体は保存しない
-- 戻す: supabase/rollback/064_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.operation_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  device_id UUID NULL,
  device_name TEXT NOT NULL DEFAULT '',
  extension_number TEXT NULL,
  operator_name TEXT NULL,
  operator_identified BOOLEAN NOT NULL DEFAULT FALSE,
  ownership_type TEXT NULL,
  source TEXT NOT NULL,
  feature TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NULL,
  target_name TEXT NOT NULL DEFAULT '',
  before_data JSONB NULL,
  after_data JSONB NULL,
  correlation_id UUID NOT NULL,
  idempotency_key TEXT NULL,
  actor_user_id UUID NULL,
  summary TEXT NOT NULL DEFAULT '',
  detail_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT operation_logs_source_chk
    CHECK (source IN ('device', 'admin', 'auto_sync', 'system')),
  CONSTRAINT operation_logs_action_chk
    CHECK (action IN (
      'create', 'update', 'delete', 'import', 'sync', 'restore',
      'complete', 'permission', 'other'
    ))
);

CREATE UNIQUE INDEX IF NOT EXISTS operation_logs_idempotency_key_uidx
  ON public.operation_logs (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS operation_logs_occurred_at_idx
  ON public.operation_logs (occurred_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS operation_logs_feature_idx
  ON public.operation_logs (feature, occurred_at DESC);

CREATE INDEX IF NOT EXISTS operation_logs_action_idx
  ON public.operation_logs (action, occurred_at DESC);

CREATE INDEX IF NOT EXISTS operation_logs_device_name_idx
  ON public.operation_logs (device_name);

CREATE INDEX IF NOT EXISTS operation_logs_operator_name_idx
  ON public.operation_logs (operator_name);

CREATE INDEX IF NOT EXISTS operation_logs_correlation_idx
  ON public.operation_logs (correlation_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.operation_log_details (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_log_id UUID NOT NULL REFERENCES public.operation_logs (id),
  line_no INTEGER NOT NULL DEFAULT 0,
  target_id TEXT NULL,
  target_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT 'update',
  before_data JSONB NULL,
  after_data JSONB NULL
);

CREATE INDEX IF NOT EXISTS operation_log_details_log_idx
  ON public.operation_log_details (operation_log_id, line_no);

COMMENT ON TABLE public.operation_logs IS
  'システム共通の操作履歴。端末名などは操作当時の値を保持する。更新・削除しない。';
COMMENT ON TABLE public.operation_log_details IS
  '一括取込などの明細。親の操作履歴と関連操作IDで追跡する。';

CREATE OR REPLACE FUNCTION public.operation_logs_forbid_mutate()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '操作履歴は変更・削除できません。';
END;
$$;

DROP TRIGGER IF EXISTS operation_logs_no_update ON public.operation_logs;
CREATE TRIGGER operation_logs_no_update
  BEFORE UPDATE OR DELETE ON public.operation_logs
  FOR EACH ROW
  EXECUTE PROCEDURE public.operation_logs_forbid_mutate();

DROP TRIGGER IF EXISTS operation_log_details_no_update ON public.operation_log_details;
CREATE TRIGGER operation_log_details_no_update
  BEFORE UPDATE OR DELETE ON public.operation_log_details
  FOR EACH ROW
  EXECUTE PROCEDURE public.operation_logs_forbid_mutate();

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
    SELECT id INTO v_existing
    FROM public.operation_logs
    WHERE idempotency_key = p_idempotency_key;
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;

  INSERT INTO public.operation_logs (
    device_id,
    device_name,
    extension_number,
    operator_name,
    operator_identified,
    ownership_type,
    source,
    feature,
    action,
    target_id,
    target_name,
    before_data,
    after_data,
    correlation_id,
    idempotency_key,
    actor_user_id,
    summary,
    detail_count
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
    COALESCE(jsonb_array_length(p_details), 0)
  )
  RETURNING id INTO v_id;

  IF p_details IS NOT NULL AND jsonb_typeof(p_details) = 'array' THEN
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

ALTER TABLE public.operation_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operation_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.operation_log_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operation_log_details FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.operation_logs FROM PUBLIC;
REVOKE ALL ON TABLE public.operation_logs FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.operation_logs TO service_role;

REVOKE ALL ON TABLE public.operation_log_details FROM PUBLIC;
REVOKE ALL ON TABLE public.operation_log_details FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.operation_log_details TO service_role;

REVOKE ALL ON FUNCTION public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB
) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_operation_log(
  UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID, TEXT, UUID, TEXT, JSONB
) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
