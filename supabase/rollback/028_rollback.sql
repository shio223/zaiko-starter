-- ============================================================
-- 028 ロールバック（020 相当の authenticated 権限へ戻す）
--
-- 注意: 完全な 020 状態の再現ではなく、主要テーブルの読み書きを
-- authenticated + is_app_user に戻す最小ロールバック。
-- 端末認証テーブル・025 以降のデータは触らない。
-- ============================================================

BEGIN;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'products','shelves','stock_movements','inventory_counts','inventory_count_lines',
    'schedule_members','schedules','schedule_assignments'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY[
    'inventory_transactions','handheld_import_logs','handheld_import_log_lines','unregistered_entries'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY[
    'schedule_emergencies','schedule_emergency_assignments',
    'schedule_day_off_requests','schedule_day_notes','paper_scans'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', t);
  END LOOP;
END $$;

-- 画面から呼んでいた主要 RPC を authenticated に戻す（020 相当）
DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.get_monthly_movement_months()',
    'public.get_monthly_movements(text, text, text)',
    'public.save_schedule(uuid, jsonb, uuid[])',
    'public.set_schedule_returned(uuid, boolean)',
    'public.save_day_off_requests(date, uuid[])',
    'public.save_schedule_day_note(date, text)',
    'public.start_schedule_emergency(uuid)',
    'public.save_schedule_emergency(uuid, jsonb, uuid[])',
    'public.set_schedule_emergency_returned(uuid, boolean)',
    'public.cancel_schedule_emergency(uuid)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', sig);
  END LOOP;
END $$;

COMMIT;
