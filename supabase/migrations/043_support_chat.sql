-- 社内サポートチャット（SEオープンチャット）
-- このファイルは新規マイグレーション。適用・db push は別承認まで行わない。
-- 既存の予定・端末・在庫データは変更しない。SE権限の行は作らない。

CREATE TABLE IF NOT EXISTS public.support_chat_operators (
  device_id UUID PRIMARY KEY REFERENCES public.registered_devices (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.support_chat_operators IS
  'SE対応の切替を許可する端末。端末名や表示名では判定しない。行が無い端末は切替不可。';

CREATE TABLE IF NOT EXISTS public.support_chat_presence (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  available BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES public.registered_devices (id) ON DELETE SET NULL
);

INSERT INTO public.support_chat_presence (id, available)
VALUES (1, FALSE)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.support_chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  body TEXT NOT NULL DEFAULT '',
  image_path TEXT,
  sender_device_id UUID NOT NULL REFERENCES public.registered_devices (id),
  sender_name TEXT NOT NULL,
  sender_line TEXT NOT NULL DEFAULT '',
  shared_device BOOLEAN NOT NULL DEFAULT FALSE,
  quote_message_id UUID REFERENCES public.support_chat_messages (id) ON DELETE SET NULL,
  request_status TEXT CHECK (request_status IS NULL OR request_status IN ('open', 'doing', 'done')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS support_chat_messages_created_idx
  ON public.support_chat_messages (created_at DESC);

CREATE TABLE IF NOT EXISTS public.support_chat_reactions (
  message_id UUID NOT NULL REFERENCES public.support_chat_messages (id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES public.registered_devices (id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 8),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, device_id, emoji)
);

CREATE TABLE IF NOT EXISTS public.support_chat_reads (
  device_id UUID PRIMARY KEY REFERENCES public.registered_devices (id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.support_chat_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_chat_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_chat_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_chat_reads ENABLE ROW LEVEL SECURITY;

-- ポリシーは作らない。anon / authenticated / PUBLIC からは拒否。
-- 読み書きは service_role の BFF だけ。RPC は追加しない。
REVOKE ALL ON public.support_chat_operators FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.support_chat_presence FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.support_chat_messages FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.support_chat_reactions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.support_chat_reads FROM PUBLIC, anon, authenticated;

-- 登録解除（status=revoked）で SE 権限行を消す。行削除時は FK の ON DELETE CASCADE でも消える。
CREATE OR REPLACE FUNCTION public.support_chat_revoke_operator()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status = 'revoked' THEN
    DELETE FROM public.support_chat_operators WHERE device_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.support_chat_revoke_operator() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS support_chat_revoke_operator ON public.registered_devices;
CREATE TRIGGER support_chat_revoke_operator
  AFTER UPDATE OF status ON public.registered_devices
  FOR EACH ROW
  EXECUTE FUNCTION public.support_chat_revoke_operator();

-- 画像バケットは非公開。storage.objects に anon/authenticated 向けポリシーは作らない。
-- 閲覧は認証済み BFF が service_role で読む。公開 URL は発行しない。
INSERT INTO storage.buckets (id, name, public)
VALUES ('support-chat', 'support-chat', FALSE)
ON CONFLICT (id) DO UPDATE SET public = FALSE;
