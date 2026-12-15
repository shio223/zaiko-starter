-- ============================================================
-- 036 事前確認（読み取りのみ・変更なし）
-- Supabase SQL Editor で実行。036 適用前に結果を保存すること。
--
-- メイン確認は 1 本の SELECT（前提オブジェクト + 036列未存在 + 件数）。
-- 期待（未適用時）:
--   has_schedules / has_emergencies / has_assignments / has_case_owner = true
--   has_start_rpc / has_cancel_rpc / has_save_rpc / has_returned_rpc = true
--   already_has_origin / already_has_started_at / already_has_status / already_has_received_at = false
--   emergency_count = バックアップ件数（現状 3）
-- ============================================================

-- 1) メイン確認（1 SELECT）
SELECT
  to_regclass('public.schedules') IS NOT NULL AS has_schedules,
  to_regclass('public.schedule_emergencies') IS NOT NULL AS has_emergencies,
  to_regclass('public.schedule_emergency_assignments') IS NOT NULL AS has_assignments,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedules' AND column_name = 'case_owner'
  ) AS has_case_owner,
  to_regprocedure('public.start_schedule_emergency(uuid)') IS NOT NULL AS has_start_rpc,
  to_regprocedure('public.cancel_schedule_emergency(uuid)') IS NOT NULL AS has_cancel_rpc,
  to_regprocedure('public.save_schedule_emergency(uuid, jsonb, uuid[])') IS NOT NULL AS has_save_rpc,
  to_regprocedure('public.set_schedule_emergency_returned(uuid, boolean)') IS NOT NULL AS has_returned_rpc,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'origin'
  ) AS already_has_origin,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'started_at'
  ) AS already_has_started_at,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'status'
  ) AS already_has_status,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'schedule_emergencies' AND column_name = 'received_at'
  ) AS already_has_received_at,
  (SELECT COUNT(*) FROM public.schedule_emergencies) AS emergency_count,
  (SELECT COUNT(*) FROM public.schedule_emergency_assignments) AS assignment_count,
  (SELECT COUNT(*) FROM public.schedule_emergencies WHERE returned_at IS NULL) AS open_count,
  (SELECT COUNT(*) FROM public.schedule_emergencies WHERE returned_at IS NOT NULL) AS returned_count;

-- 2) 突発に紐づく元予定の entry_type 分布（参考。origin 推定には使わない）
SELECT s.entry_type, COUNT(*) AS n
FROM public.schedule_emergencies AS e
JOIN public.schedules AS s ON s.id = e.schedule_id
GROUP BY s.entry_type
ORDER BY s.entry_type;

-- 3) site_name が「突発」の予定（emergency 有無）。自動削除・自動判定禁止
SELECT
  s.id,
  s.schedule_date,
  s.created_at,
  s.customer_name,
  s.site_name,
  s.case_owner,
  s.series_id,
  (e.id IS NOT NULL) AS has_emergency,
  e.id AS emergency_id,
  e.returned_at AS emergency_returned_at
FROM public.schedules AS s
LEFT JOIN public.schedule_emergencies AS e ON e.schedule_id = s.id
WHERE btrim(s.site_name) = '突発'
ORDER BY s.created_at;
