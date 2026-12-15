-- ============================================================
-- 037 事前確認（読み取りのみ）
-- 期待: 036 済み / already_has_037 的な列変更は無し（RPC 差し替えのみ）
-- ============================================================

SELECT
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'received_at'
  ) AS has_received_at,
  to_regprocedure('public.create_standalone_emergency(jsonb, uuid[])') IS NOT NULL AS has_create_standalone,
  to_regprocedure('public.save_schedule_emergency(uuid, jsonb, uuid[])') IS NOT NULL AS has_save,
  (SELECT COUNT(*) FROM public.schedule_emergencies) AS emergency_count;
