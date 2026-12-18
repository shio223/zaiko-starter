-- スケジュール関連の直接アクセスを遮断する。
-- 020 と 028 は再適用しない。予定・社員・端末・在庫の行は更新しない。
-- 画面は端末認証済みの BFF（service_role）経由なので、その経路は残す。
-- is_app_user と is_app_admin の権限は変えない。
-- 047 の固定休曜日テーブルが未作成なら、その2表だけ飛ばす。

BEGIN;

DO $$
DECLARE
  t text;
  pol record;
  required text[] := ARRAY[
    'schedules',
    'schedule_members',
    'schedule_assignments',
    'schedule_day_off_requests',
    'schedule_day_notes',
    'schedule_emergencies',
    'schedule_emergency_assignments',
    'schedule_business_day_overrides',
    'schedule_equipment_units',
    'held_works',
    'paper_scans'
  ];
  optional text[] := ARRAY[
    'schedule_member_fixed_offs',
    'schedule_member_fixed_off_exceptions'
  ];
BEGIN
  FOREACH t IN ARRAY required || optional
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      IF t = ANY (required) THEN
        RAISE EXCEPTION 'スケジュール表 public.% がありません。', t;
      END IF;
      RAISE NOTICE 'skip missing table public.%', t;
      CONTINUE;
    END IF;

    FOR pol IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = t
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
    END LOOP;

    EXECUTE format(
      'REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',
      t
    );
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- スケジュール名のビューがあれば、同じように公開ロールから外す。現在の本番にはビューはない。
DO $$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('v', 'm')
      AND (
        c.relname LIKE 'schedule%'
        OR c.relname LIKE 'held%'
        OR c.relname = 'paper_scans'
      )
  LOOP
    EXECUTE format(
      'REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',
      v.relname
    );
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO service_role', v.relname);
  END LOOP;
END $$;

-- スケジュールを読む・書く関数。SECURITY DEFINER で予定を書く関数は本番に無い。
-- ここに挙がる関数はすべて SECURITY INVOKER だが、表権限とセットで実行権限も閉じる。
-- is_app_user / is_app_admin は名前で除外する。
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_language l ON l.oid = p.prolang
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND l.lanname IN ('plpgsql', 'sql')
      AND p.proname NOT IN ('is_app_user', 'is_app_admin')
      AND (
        p.proname = ANY (ARRAY[
          'assert_valid_field_member_ids',
          'begin_schedule_emergency',
          'cancel_schedule_emergency',
          'create_standalone_emergency',
          'promote_held_work',
          'replace_schedule_equipment_units',
          'save_day_off_requests',
          'save_day_off_requests_with_period',
          'save_scanned_schedule',
          'save_schedule',
          'save_schedule_day_note',
          'save_schedule_emergency',
          'save_schedule_with_equipment_units',
          'schedule_set_updated_at',
          'schedules_enforce_factory_work',
          'set_schedule_emergency_returned',
          'set_schedule_returned',
          'start_schedule_emergency',
          'sync_schedule_equipment_units_from_legacy',
          'sync_standalone_schedule_from_emergency',
          'tg_schedule_emergencies_sync_status',
          'unbegin_schedule_emergency'
        ])
        OR pg_get_functiondef(p.oid) ~* 'schedules|schedule_|held_works|paper_scans'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regprocedure('public.is_app_user()') IS NOT NULL THEN
    IF NOT has_function_privilege('anon', 'public.is_app_user()', 'execute')
       OR NOT has_function_privilege('authenticated', 'public.is_app_user()', 'execute') THEN
      RAISE EXCEPTION 'is_app_user の実行権限が変わっています。';
    END IF;
  END IF;

  IF to_regprocedure('public.is_app_admin()') IS NOT NULL THEN
    IF NOT has_function_privilege('anon', 'public.is_app_admin()', 'execute')
       OR NOT has_function_privilege('authenticated', 'public.is_app_admin()', 'execute') THEN
      RAISE EXCEPTION 'is_app_admin の実行権限が変わっています。';
    END IF;
  END IF;

  IF has_table_privilege('anon', 'public.schedules', 'SELECT')
     OR has_table_privilege('authenticated', 'public.schedules', 'SELECT')
     OR has_table_privilege('anon', 'public.schedules', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.schedules', 'UPDATE') THEN
    RAISE EXCEPTION 'schedules が公開ロールからアクセスできます。';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.schedules', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.schedules', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.schedule_members', 'UPDATE') THEN
    RAISE EXCEPTION 'service_role のスケジュール操作が残っていません。';
  END IF;

  IF to_regprocedure('public.save_schedule(uuid,jsonb,uuid[])') IS NOT NULL THEN
    IF has_function_privilege('anon', 'public.save_schedule(uuid,jsonb,uuid[])', 'execute')
       OR has_function_privilege('authenticated', 'public.save_schedule(uuid,jsonb,uuid[])', 'execute')
       OR NOT has_function_privilege('service_role', 'public.save_schedule(uuid,jsonb,uuid[])', 'execute') THEN
      RAISE EXCEPTION 'save_schedule の実行権限が想定と違います。';
    END IF;
  END IF;

  IF to_regprocedure('public.set_schedule_returned(uuid,boolean)') IS NOT NULL THEN
    IF has_function_privilege('anon', 'public.set_schedule_returned(uuid,boolean)', 'execute')
       OR NOT has_function_privilege('service_role', 'public.set_schedule_returned(uuid,boolean)', 'execute') THEN
      RAISE EXCEPTION 'set_schedule_returned の実行権限が想定と違います。';
    END IF;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
