-- ============================================================
-- 038 事前確認（読み取りのみ）
-- ============================================================

SELECT
  to_regclass('public.registered_devices') AS registered_devices,
  to_regclass('public.app_announcements') AS app_announcements_already,
  to_regclass('public.app_announcement_targets') AS targets_already,
  to_regclass('public.app_announcement_acks') AS acks_already,
  to_regprocedure('public.zaiko_web_update_updated_at_column()') IS NOT NULL AS has_updated_at_fn,
  to_regprocedure(
    'public.create_app_announcement(text, text, text, timestamp with time zone, uuid, jsonb)'
  ) IS NOT NULL AS create_rpc_already,
  to_regprocedure(
    'public.ack_app_announcement(uuid, uuid)'
  ) IS NOT NULL AS ack_rpc_already;
