-- ============================================================
-- 038: お知らせ配信（管理者配信・端末／社員確認）【最終版】
--
-- 設計要点:
--   ・配信対象は作成時に person / device 行としてスナップショット固定
--     （「全員」もその時点の有効社員・共用端末を展開して保存）
--   ・後から登録した新規社員には過去配信が届かない
--   ・既対象社員の新端末は person_key 一致により確認状態を引き継ぐ
--   ・対象人数は recipient_count と targets 行で固定（後から増減しない）
--   ・端末削除時も targets / acks は残す（FK は ON DELETE SET NULL + snapshot UUID）
--   ・本体と targets は RPC 一括作成（途中失敗で不完全配信を作らない）
--   ・ack は配信対象との一致を RPC 内で検証。人物キーは端末行から導出
--   ・SECURITY INVOKER（037 等と同様。呼び出しは service_role BFF のみ）
--
-- 権限: service_role のみ（BFF 経由。anon/authenticated 直接不可）
-- 前提: 025 registered_devices / zaiko_web_update_updated_at_column
-- 戻す: supabase/rollback/038_rollback.sql
-- ※ 承認後にのみ本番適用すること
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.app_announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  -- all = 作成時に全員へ展開して targets へ保存したことを示す（ライブ展開はしない）
  target_mode TEXT NOT NULL
    CHECK (target_mode IN ('all', 'persons', 'devices', 'mixed')),
  -- 作成時の宛先ユニット数（person + device）。後から変更しない
  recipient_count INTEGER NOT NULL
    CHECK (recipient_count > 0),
  expires_at TIMESTAMPTZ NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'stopped')),
  stopped_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT app_announcements_title_not_blank CHECK (btrim(title) <> ''),
  CONSTRAINT app_announcements_body_not_blank CHECK (btrim(body) <> '')
);

CREATE INDEX IF NOT EXISTS app_announcements_status_created_idx
  ON public.app_announcements (status, created_at DESC);

CREATE INDEX IF NOT EXISTS app_announcements_expires_idx
  ON public.app_announcements (expires_at)
  WHERE expires_at IS NOT NULL;

COMMENT ON TABLE public.app_announcements IS
  '管理者からのお知らせ。配信対象は app_announcement_targets のスナップショット。';

COMMENT ON COLUMN public.app_announcements.recipient_count IS
  '作成時の配信対象ユニット数。後から増減させない。';

CREATE TABLE IF NOT EXISTS public.app_announcement_targets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id UUID NOT NULL
    REFERENCES public.app_announcements (id) ON DELETE CASCADE,
  -- person / device のみ（all 行は持たない。全員は作成時に展開する）
  target_type TEXT NOT NULL
    CHECK (target_type IN ('person', 'device')),
  -- person: line:{内線} または device:{端末ID}（内線55 free_name は後者）
  person_key TEXT NULL,
  -- 端末への現参照（端末物理削除時は NULL になる）
  device_id UUID NULL
    REFERENCES public.registered_devices (id) ON DELETE SET NULL,
  -- 端末IDの不変コピー（削除後も履歴・照合用に残す）
  device_id_snapshot UUID NULL,
  label_snapshot TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT app_announcement_targets_shape CHECK (
    (target_type = 'person'
      AND person_key IS NOT NULL AND btrim(person_key) <> ''
      AND device_id IS NULL AND device_id_snapshot IS NULL)
    OR (target_type = 'device'
      AND device_id_snapshot IS NOT NULL
      AND person_key IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS app_announcement_targets_person_uidx
  ON public.app_announcement_targets (announcement_id, person_key)
  WHERE target_type = 'person';

CREATE UNIQUE INDEX IF NOT EXISTS app_announcement_targets_device_snap_uidx
  ON public.app_announcement_targets (announcement_id, device_id_snapshot)
  WHERE target_type = 'device';

CREATE INDEX IF NOT EXISTS app_announcement_targets_announcement_idx
  ON public.app_announcement_targets (announcement_id);

CREATE INDEX IF NOT EXISTS app_announcement_targets_device_id_idx
  ON public.app_announcement_targets (device_id)
  WHERE device_id IS NOT NULL;

COMMENT ON TABLE public.app_announcement_targets IS
  '配信対象スナップショット。作成後は行を増やさない。端末削除でも行は残る。';

CREATE TABLE IF NOT EXISTS public.app_announcement_acks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id UUID NOT NULL
    REFERENCES public.app_announcements (id) ON DELETE CASCADE,
  -- 社員宛て確認（同一人物の他端末でも確認済み）
  person_key TEXT NULL,
  -- 端末指定／共用の確認（現参照。削除時 NULL）
  device_id UUID NULL
    REFERENCES public.registered_devices (id) ON DELETE SET NULL,
  device_id_snapshot UUID NULL,
  -- 実際に押した端末（削除時 NULL）
  acked_by_device_id UUID NULL
    REFERENCES public.registered_devices (id) ON DELETE SET NULL,
  acked_by_device_id_snapshot UUID NULL,
  -- 確認者表示名（端末名・氏名のスナップショット）
  display_name TEXT NOT NULL DEFAULT '',
  acked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT app_announcement_acks_one_scope CHECK (
    (person_key IS NOT NULL AND btrim(person_key) <> ''
      AND device_id IS NULL AND device_id_snapshot IS NULL)
    OR (device_id_snapshot IS NOT NULL AND person_key IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS app_announcement_acks_person_uidx
  ON public.app_announcement_acks (announcement_id, person_key)
  WHERE person_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS app_announcement_acks_device_snap_uidx
  ON public.app_announcement_acks (announcement_id, device_id_snapshot)
  WHERE device_id_snapshot IS NOT NULL;

CREATE INDEX IF NOT EXISTS app_announcement_acks_announcement_idx
  ON public.app_announcement_acks (announcement_id, acked_at DESC);

COMMENT ON TABLE public.app_announcement_acks IS
  '確認履歴。display_name / acked_at を保持。端末削除でも行は残る。';

DROP TRIGGER IF EXISTS app_announcements_set_updated_at ON public.app_announcements;
CREATE TRIGGER app_announcements_set_updated_at
  BEFORE UPDATE ON public.app_announcements
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

-- ------------------------------------------------------------
-- 一括作成 RPC（本体 + targets を同一トランザクション）
-- p_targets: [{ "target_type":"person"|"device", "person_key":?, "device_id":?, "label_snapshot":? }, ...]
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_app_announcement(
  p_title TEXT,
  p_body TEXT,
  p_target_mode TEXT,
  p_expires_at TIMESTAMPTZ,
  p_created_by UUID,
  p_targets JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_count INTEGER;
  v_elem JSONB;
  v_type TEXT;
  v_person TEXT;
  v_device UUID;
  v_label TEXT;
BEGIN
  IF p_target_mode IS NULL OR p_target_mode NOT IN ('all', 'persons', 'devices', 'mixed') THEN
    RAISE EXCEPTION 'invalid target_mode' USING ERRCODE = '22023';
  END IF;
  IF p_title IS NULL OR btrim(p_title) = '' OR p_body IS NULL OR btrim(p_body) = '' THEN
    RAISE EXCEPTION 'title and body required' USING ERRCODE = '22023';
  END IF;
  IF p_targets IS NULL OR jsonb_typeof(p_targets) <> 'array' OR jsonb_array_length(p_targets) < 1 THEN
    RAISE EXCEPTION 'targets required' USING ERRCODE = '22023';
  END IF;
  IF p_expires_at IS NOT NULL AND p_expires_at <= NOW() THEN
    RAISE EXCEPTION 'expires_at must be in the future' USING ERRCODE = '22023';
  END IF;

  v_count := jsonb_array_length(p_targets);

  INSERT INTO public.app_announcements (
    title, body, target_mode, recipient_count, expires_at, status, created_by
  ) VALUES (
    btrim(p_title), btrim(p_body), p_target_mode, v_count, p_expires_at, 'active', p_created_by
  )
  RETURNING id INTO v_id;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(p_targets)
  LOOP
    v_type := v_elem->>'target_type';
    v_label := COALESCE(NULLIF(btrim(COALESCE(v_elem->>'label_snapshot', '')), ''), '');
    IF v_type = 'person' THEN
      v_person := NULLIF(btrim(COALESCE(v_elem->>'person_key', '')), '');
      IF v_person IS NULL THEN
        RAISE EXCEPTION 'person_key required' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.app_announcement_targets (
        announcement_id, target_type, person_key, device_id, device_id_snapshot, label_snapshot
      ) VALUES (
        v_id, 'person', v_person, NULL, NULL, v_label
      );
    ELSIF v_type = 'device' THEN
      BEGIN
        v_device := NULLIF(btrim(COALESCE(v_elem->>'device_id', '')), '')::UUID;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'invalid device_id' USING ERRCODE = '22023';
      END;
      IF v_device IS NULL THEN
        RAISE EXCEPTION 'device_id required' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.app_announcement_targets (
        announcement_id, target_type, person_key, device_id, device_id_snapshot, label_snapshot
      ) VALUES (
        v_id, 'device', NULL, v_device, v_device, v_label
      );
    ELSE
      RAISE EXCEPTION 'invalid target_type' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.create_app_announcement(TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, JSONB) IS
  'お知らせ本体と配信対象スナップショットを一括作成。SECURITY INVOKER・service_role のみ。';

-- ------------------------------------------------------------
-- 確認 RPC
-- ・入力は announcement_id と「認証済み端末ID」のみ
-- ・person_key / display_name は registered_devices からサーバー導出
-- ・配信対象スナップショットと一致しない場合は拒否（acks を作らない）
-- ・社員対象があれば person スコープ優先（端末指定との重複時の整合）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ack_app_announcement(
  p_announcement_id UUID,
  p_acked_by_device_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_status TEXT;
  v_expires TIMESTAMPTZ;
  v_device public.registered_devices%ROWTYPE;
  v_person_key TEXT;
  v_line TEXT;
  v_display TEXT;
  v_has_person BOOLEAN := FALSE;
  v_has_device BOOLEAN := FALSE;
BEGIN
  IF p_announcement_id IS NULL OR p_acked_by_device_id IS NULL THEN
    RETURN 'not_found';
  END IF;

  SELECT status, expires_at INTO v_status, v_expires
  FROM public.app_announcements
  WHERE id = p_announcement_id;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_status <> 'active' OR (v_expires IS NOT NULL AND v_expires <= NOW()) THEN
    RETURN 'stopped';
  END IF;

  SELECT * INTO v_device
  FROM public.registered_devices
  WHERE id = p_acked_by_device_id
    AND status = 'active';
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  -- 人物キーは端末行から導出（クライアント入力を使わない）
  -- 内線55（free_name）は氏名同姓同名があり得るため device:{id}
  IF v_device.ownership_type = 'personal' THEN
    v_line := NULLIF(btrim(COALESCE(v_device.external_line_number, '')), '');
    IF v_line IS NULL THEN
      RETURN 'not_targeted';
    END IF;
    IF v_line = '55' THEN
      v_person_key := 'device:' || v_device.id::TEXT;
    ELSE
      v_person_key := 'line:' || v_line;
    END IF;
  ELSE
    v_person_key := NULL;
  END IF;

  v_display := NULLIF(btrim(COALESCE(v_device.registered_display_name, '')), '');
  IF v_display IS NULL THEN
    v_display := NULLIF(btrim(COALESCE(v_device.device_label, '')), '');
  END IF;
  IF v_display IS NULL THEN
    IF v_device.ownership_type = 'shared' THEN
      v_display := '共用端末';
    ELSE
      v_display := '（名称なし）';
    END IF;
  END IF;

  IF v_person_key IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.app_announcement_targets t
      WHERE t.announcement_id = p_announcement_id
        AND t.target_type = 'person'
        AND t.person_key = v_person_key
    ) INTO v_has_person;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.app_announcement_targets t
    WHERE t.announcement_id = p_announcement_id
      AND t.target_type = 'device'
      AND (
        t.device_id_snapshot = v_device.id
        OR t.device_id = v_device.id
      )
  ) INTO v_has_device;

  -- 対象外は確認記録を作らない
  IF NOT v_has_person AND NOT v_has_device THEN
    RETURN 'not_targeted';
  END IF;

  -- 社員対象があれば person 優先（同一人物の端末指定重複でも1人分の確認に揃える）
  IF v_has_person THEN
    INSERT INTO public.app_announcement_acks (
      announcement_id, person_key, device_id, device_id_snapshot,
      acked_by_device_id, acked_by_device_id_snapshot, display_name
    ) VALUES (
      p_announcement_id, v_person_key, NULL, NULL,
      v_device.id, v_device.id, v_display
    )
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO public.app_announcement_acks (
      announcement_id, person_key, device_id, device_id_snapshot,
      acked_by_device_id, acked_by_device_id_snapshot, display_name
    ) VALUES (
      p_announcement_id, NULL, v_device.id, v_device.id,
      v_device.id, v_device.id, v_display
    )
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN 'ok';
END;
$$;

COMMENT ON FUNCTION public.ack_app_announcement(UUID, UUID) IS
  'お知らせ確認。対象一致を検証し、人物キーは端末行から導出。SECURITY INVOKER・冪等。';

ALTER TABLE public.app_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_announcements FORCE ROW LEVEL SECURITY;
ALTER TABLE public.app_announcement_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_announcement_targets FORCE ROW LEVEL SECURITY;
ALTER TABLE public.app_announcement_acks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_announcement_acks FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_announcements FROM PUBLIC;
REVOKE ALL ON TABLE public.app_announcements FROM anon, authenticated;
GRANT ALL ON TABLE public.app_announcements TO service_role;

REVOKE ALL ON TABLE public.app_announcement_targets FROM PUBLIC;
REVOKE ALL ON TABLE public.app_announcement_targets FROM anon, authenticated;
GRANT ALL ON TABLE public.app_announcement_targets TO service_role;

REVOKE ALL ON TABLE public.app_announcement_acks FROM PUBLIC;
REVOKE ALL ON TABLE public.app_announcement_acks FROM anon, authenticated;
GRANT ALL ON TABLE public.app_announcement_acks TO service_role;

REVOKE ALL ON FUNCTION public.create_app_announcement(TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_app_announcement(TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_app_announcement(TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.ack_app_announcement(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ack_app_announcement(UUID, UUID) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ack_app_announcement(UUID, UUID) TO service_role;

COMMIT;
