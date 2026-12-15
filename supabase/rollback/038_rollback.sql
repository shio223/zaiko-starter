-- ============================================================
-- 038 rollback: お知らせ配信テーブル・RPC を削除
-- ============================================================

BEGIN;

DROP FUNCTION IF EXISTS public.ack_app_announcement(UUID, UUID);
DROP FUNCTION IF EXISTS public.ack_app_announcement(UUID, TEXT, UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.create_app_announcement(TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, JSONB);

DROP TABLE IF EXISTS public.app_announcement_acks CASCADE;
DROP TABLE IF EXISTS public.app_announcement_targets CASCADE;
DROP TABLE IF EXISTS public.app_announcements CASCADE;

COMMIT;
