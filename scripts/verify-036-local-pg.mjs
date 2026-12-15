#!/usr/bin/env node
/**
 * 036 を本番と分離したローカル DB（PGlite = Postgres 互換）で検証する。
 * 本番・Supabase には一切接続しない。
 *
 * 実行: node scripts/verify-036-local-pg.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const results = [];

function ok(name, cond, detail = "") {
  results.push({ name, ok: Boolean(cond), detail });
  const mark = cond ? "PASS" : "FAIL";
  console.log(`${mark}: ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) throw new Error(`Assertion failed: ${name}`);
}

async function q(db, sql, params = []) {
  return db.query(sql, params);
}

async function scalar(db, sql, params = []) {
  const r = await q(db, sql, params);
  const row = r.rows[0];
  return row ? Object.values(row)[0] : null;
}

async function bootstrapPre036(db) {
  // roles（REVOKE/GRANT 用）
  await db.exec(`
    DO $$ BEGIN
      CREATE ROLE anon NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
    DO $$ BEGIN
      CREATE ROLE authenticated NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
    DO $$ BEGIN
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
  `);

  await db.exec(`
    CREATE OR REPLACE FUNCTION public.is_app_user()
    RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;

    CREATE TABLE public.schedule_members (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL CHECK (btrim(name) <> ''),
      display_order INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE OR REPLACE FUNCTION public.schedule_set_updated_at()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
    $$;

    CREATE TABLE public.schedules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      schedule_date DATE NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'visit'
        CHECK (entry_type IN ('visit', 'office', 'off', 'exam', 'training', 'other')),
      customer_name TEXT NOT NULL DEFAULT '',
      site_name TEXT NOT NULL DEFAULT '',
      equipment_name TEXT NOT NULL DEFAULT '',
      inspection_type TEXT NOT NULL DEFAULT '',
      start_time TIME NULL,
      end_time TIME NULL,
      notes TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'manual'
        CHECK (source_type IN ('manual', 'maintenance')),
      source_id TEXT NULL,
      returned_at TIMESTAMPTZ NULL,
      is_tentative BOOLEAN NOT NULL DEFAULT FALSE,
      series_id UUID NULL,
      case_owner TEXT NULL
        CHECK (case_owner IS NULL OR case_owner IN ('衣笠', '蔵元', '深澤', '塩田')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT schedules_visit_requires_customer_or_site CHECK (
        entry_type <> 'visit'
        OR btrim(customer_name) <> ''
        OR btrim(site_name) <> ''
      )
    );

    CREATE TRIGGER schedules_set_updated_at
      BEFORE UPDATE ON public.schedules
      FOR EACH ROW EXECUTE FUNCTION public.schedule_set_updated_at();

    CREATE TABLE public.schedule_assignments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      schedule_id UUID NOT NULL REFERENCES public.schedules(id) ON DELETE CASCADE,
      member_id UUID NOT NULL REFERENCES public.schedule_members(id) ON DELETE RESTRICT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT schedule_assignments_unique UNIQUE (schedule_id, member_id)
    );

    CREATE TABLE public.schedule_emergencies (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      schedule_id UUID NOT NULL UNIQUE REFERENCES public.schedules(id) ON DELETE CASCADE,
      customer_name TEXT NOT NULL DEFAULT '',
      site_name TEXT NOT NULL DEFAULT '',
      equipment_name TEXT NOT NULL DEFAULT '',
      inspection_type TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      returned_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- origin/started_at/received_at/status は 036 で追加

    CREATE TRIGGER schedule_emergencies_set_updated_at
      BEFORE UPDATE ON public.schedule_emergencies
      FOR EACH ROW EXECUTE FUNCTION public.schedule_set_updated_at();

    CREATE TABLE public.schedule_emergency_assignments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      emergency_id UUID NOT NULL REFERENCES public.schedule_emergencies(id) ON DELETE CASCADE,
      member_id UUID NOT NULL REFERENCES public.schedule_members(id) ON DELETE RESTRICT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT schedule_emergency_assignments_unique UNIQUE (emergency_id, member_id)
    );
  `);

  // 023 相当 RPC（旧アプリ）
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.start_schedule_emergency(p_schedule_id UUID)
    RETURNS UUID LANGUAGE plpgsql SECURITY INVOKER AS $$
    DECLARE
      v_entry_type TEXT;
      v_returned_at TIMESTAMPTZ;
      v_id UUID;
    BEGIN
      SELECT s.entry_type, s.returned_at INTO v_entry_type, v_returned_at
      FROM public.schedules AS s WHERE s.id = p_schedule_id FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'schedule not found: %', p_schedule_id USING ERRCODE = 'P0002'; END IF;
      SELECT e.id INTO v_id FROM public.schedule_emergencies AS e WHERE e.schedule_id = p_schedule_id;
      IF v_id IS NOT NULL THEN RETURN v_id; END IF;
      IF v_entry_type <> 'visit' THEN
        RAISE EXCEPTION 'only visit schedules can have an emergency: %', p_schedule_id USING ERRCODE = '22023';
      END IF;
      IF v_returned_at IS NOT NULL THEN
        RAISE EXCEPTION 'schedule already returned: %', p_schedule_id USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.schedule_emergencies (schedule_id) VALUES (p_schedule_id)
      ON CONFLICT (schedule_id) DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NULL THEN
        SELECT e.id INTO v_id FROM public.schedule_emergencies AS e WHERE e.schedule_id = p_schedule_id;
        RETURN v_id;
      END IF;
      INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
      SELECT v_id, a.member_id FROM public.schedule_assignments AS a WHERE a.schedule_id = p_schedule_id
      ON CONFLICT (emergency_id, member_id) DO NOTHING;
      RETURN v_id;
    END;
    $$;

    CREATE OR REPLACE FUNCTION public.save_schedule_emergency(p_id UUID, p_data JSONB, p_member_ids UUID[])
    RETURNS UUID LANGUAGE plpgsql SECURITY INVOKER AS $$
    DECLARE
      v_id UUID;
      v_member_ids UUID[] := COALESCE(p_member_ids, ARRAY[]::UUID[]);
    BEGIN
      UPDATE public.schedule_emergencies AS e SET
        customer_name = CASE WHEN p_data ? 'customer_name' THEN btrim(COALESCE(p_data->>'customer_name', '')) ELSE e.customer_name END,
        site_name = CASE WHEN p_data ? 'site_name' THEN btrim(COALESCE(p_data->>'site_name', '')) ELSE e.site_name END,
        equipment_name = CASE WHEN p_data ? 'equipment_name' THEN btrim(COALESCE(p_data->>'equipment_name', '')) ELSE e.equipment_name END,
        inspection_type = CASE WHEN p_data ? 'inspection_type' THEN btrim(COALESCE(p_data->>'inspection_type', '')) ELSE e.inspection_type END,
        notes = CASE WHEN p_data ? 'notes' THEN COALESCE(p_data->>'notes', '') ELSE e.notes END
      WHERE e.id = p_id RETURNING e.id INTO v_id;
      IF v_id IS NULL THEN RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002'; END IF;
      DELETE FROM public.schedule_emergency_assignments
      WHERE emergency_id = v_id AND NOT (member_id = ANY (v_member_ids));
      INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id)
      SELECT v_id, m.member_id FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
      ON CONFLICT (emergency_id, member_id) DO NOTHING;
      RETURN v_id;
    END;
    $$;

    CREATE OR REPLACE FUNCTION public.set_schedule_emergency_returned(p_id UUID, p_returned BOOLEAN)
    RETURNS TABLE (id UUID, returned_at TIMESTAMPTZ) LANGUAGE plpgsql SECURITY INVOKER AS $$
    BEGIN
      IF p_returned IS NULL THEN RAISE EXCEPTION 'p_returned is required' USING ERRCODE = '22004'; END IF;
      RETURN QUERY
      UPDATE public.schedule_emergencies AS e
      SET returned_at = CASE WHEN p_returned THEN COALESCE(e.returned_at, NOW()) ELSE NULL END
      WHERE e.id = p_id
      RETURNING e.id, e.returned_at;
      IF NOT FOUND THEN RAISE EXCEPTION 'emergency not found: %', p_id USING ERRCODE = 'P0002'; END IF;
    END;
    $$;

    CREATE OR REPLACE FUNCTION public.cancel_schedule_emergency(p_id UUID)
    RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER AS $$
    DECLARE v_id UUID;
    BEGIN
      DELETE FROM public.schedule_emergencies AS e WHERE e.id = p_id RETURNING e.id INTO v_id;
      RETURN v_id IS NOT NULL;
    END;
    $$;
  `);
}

async function seedProductionLike(db) {
  // 本番バックアップ相当の2突発＋孤立突発予定
  await db.exec(`
    INSERT INTO public.schedule_members (id, name, display_order) VALUES
      ('f0021172-03c6-4f23-b642-1896a9736333', '紘平', 60),
      ('ae3013eb-0f3d-47dc-bc9e-c464dca61cd3', '松浦', 40),
      ('7d4ba582-6461-4307-90c4-f38391b981a0', '内海', 20),
      ('99096812-18e7-48fd-91fc-3427bb7b91b0', '健吾', 10),
      ('cc0e71d9-2991-43be-a34a-7ad9fc6abec3', 'バオ', 30),
      ('c2ae8d3a-6b6e-4c95-9ab6-47f6bf4ae7fa', '山田', 70),
      ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1', '衣笠', 1);

    -- A: 吉川工業（オープン突発）
    INSERT INTO public.schedules (
      id, schedule_date, entry_type, customer_name, site_name, equipment_name, notes
    ) VALUES (
      '79524892-ec54-4368-b685-d3c151c37b64',
      '2026-11-30', 'visit', '', '吉川工業 網干工場', 'V875WDV4 - JAHM', '点検周期：1年'
    );
    INSERT INTO public.schedule_assignments (schedule_id, member_id) VALUES
      ('79524892-ec54-4368-b685-d3c151c37b64', 'f0021172-03c6-4f23-b642-1896a9736333'),
      ('79524892-ec54-4368-b685-d3c151c37b64', 'ae3013eb-0f3d-47dc-bc9e-c464dca61cd3');
    INSERT INTO public.schedule_emergencies (
      id, schedule_id, returned_at, created_at, updated_at
    ) VALUES (
      'def3a7bb-7773-4329-b119-271cbaf67853',
      '79524892-ec54-4368-b685-d3c151c37b64',
      NULL,
      '2026-12-01T08:43:44.40998+00:00',
      '2026-12-01T08:43:44.40998+00:00'
    );
    INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id) VALUES
      ('def3a7bb-7773-4329-b119-271cbaf67853', 'f0021172-03c6-4f23-b642-1896a9736333'),
      ('def3a7bb-7773-4329-b119-271cbaf67853', 'ae3013eb-0f3d-47dc-bc9e-c464dca61cd3');

    -- B: 兵庫西（帰社済・series）
    INSERT INTO public.schedules (
      id, schedule_date, entry_type, customer_name, site_name, equipment_name, notes, series_id
    ) VALUES (
      '36980ffd-1f3a-44c1-b346-e994e1505a7c',
      '2026-12-11', 'visit',
      'コベルコ・コンプレッサ㈱小林様(工場)',
      '兵庫西 (5号炉-No.1)', 'ES11AD-6MⅡ',
      '2日目/3日',
      'f4ea41a5-87a5-4d9d-ad78-966454527e8f'
    );
    INSERT INTO public.schedules (
      id, schedule_date, entry_type, customer_name, site_name, series_id
    ) VALUES (
      '0e5826f9-4ac7-4f83-81a5-0cc044a72cec',
      '2026-12-14', 'visit',
      'コベルコ・コンプレッサ㈱小林様(工場)',
      '兵庫西 (5号炉-No.1)',
      'f4ea41a5-87a5-4d9d-ad78-966454527e8f'
    );
    INSERT INTO public.schedule_assignments (schedule_id, member_id) VALUES
      ('36980ffd-1f3a-44c1-b346-e994e1505a7c', 'cc0e71d9-2991-43be-a34a-7ad9fc6abec3'),
      ('36980ffd-1f3a-44c1-b346-e994e1505a7c', 'ae3013eb-0f3d-47dc-bc9e-c464dca61cd3'),
      ('36980ffd-1f3a-44c1-b346-e994e1505a7c', 'c2ae8d3a-6b6e-4c95-9ab6-47f6bf4ae7fa');
    INSERT INTO public.schedule_emergencies (
      id, schedule_id, returned_at, created_at, updated_at
    ) VALUES (
      '8e458fbd-ce29-46e5-8577-b952d85c0375',
      '36980ffd-1f3a-44c1-b346-e994e1505a7c',
      '2026-12-11T08:26:25.528559+00:00',
      '2026-12-11T08:02:54.500488+00:00',
      '2026-12-11T08:26:25.528559+00:00'
    );
    INSERT INTO public.schedule_emergency_assignments (emergency_id, member_id) VALUES
      ('8e458fbd-ce29-46e5-8577-b952d85c0375', '7d4ba582-6461-4307-90c4-f38391b981a0'),
      ('8e458fbd-ce29-46e5-8577-b952d85c0375', '99096812-18e7-48fd-91fc-3427bb7b91b0');

    -- 孤立「テスト／突発」（emergency なし）
    INSERT INTO public.schedules (
      id, schedule_date, entry_type, customer_name, site_name, created_at, updated_at
    ) VALUES (
      '9e791167-49ac-42fc-9464-19918089226b',
      '2026-12-15', 'visit', 'テスト', '突発',
      '2026-12-15T07:31:27.529869+00:00',
      '2026-12-15T07:51:11.035668+00:00'
    );
  `);
}

async function applySqlFile(db, relPath) {
  const sql = readFileSync(join(root, relPath), "utf8");
  await db.exec(sql);
}

async function main() {
  console.log("=== 036 local PGlite verification (no production) ===\n");
  const db = new PGlite();

  await bootstrapPre036(db);
  await seedProductionLike(db);
  ok("seed emergencies=2", (await scalar(db, "SELECT COUNT(*)::int FROM schedule_emergencies")) === 2);
  ok(
    "orphan schedule exists",
    (await scalar(
      db,
      "SELECT COUNT(*)::int FROM schedules WHERE id = '9e791167-49ac-42fc-9464-19918089226b'"
    )) === 1
  );

  // --- apply 036 ---
  await applySqlFile(db, "supabase/migrations/036_emergency_origin_and_start.sql");
  ok("036 columns exist", Boolean(await scalar(db, `
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_name='schedule_emergencies' AND column_name='status'
    )
  `)));

  const after = await q(db, `
    SELECT origin, status, started_at IS NULL AS started_null, returned_at IS NOT NULL AS has_returned
    FROM schedule_emergencies ORDER BY created_at
  `);
  ok("existing both origin=unknown", after.rows.every((r) => r.origin === "unknown"));
  ok("existing started_at all null", after.rows.every((r) => r.started_null === true));
  ok(
    "open→in_progress returned→returned",
    after.rows[0].status === "in_progress" &&
      after.rows[0].has_returned === false &&
      after.rows[1].status === "returned" &&
      after.rows[1].has_returned === true
  );
  ok(
    "existing 2 emergencies preserved",
    (await scalar(db, "SELECT COUNT(*)::int FROM schedule_emergencies")) === 2
  );
  ok(
    "parent schedules for A/B preserved",
    (await scalar(
      db,
      `SELECT COUNT(*)::int FROM schedules WHERE id IN (
        '79524892-ec54-4368-b685-d3c151c37b64',
        '36980ffd-1f3a-44c1-b346-e994e1505a7c',
        '0e5826f9-4ac7-4f83-81a5-0cc044a72cec'
      )`
    )) === 3
  );

  // --- old-app path after 036: start + save + return ---
  const visitId = await scalar(
    db,
    `INSERT INTO schedules (schedule_date, entry_type, customer_name, site_name)
     VALUES ('2026-12-15','visit','旧アプリ客先','旧現場') RETURNING id`
  );
  await q(db, `INSERT INTO schedule_assignments (schedule_id, member_id) VALUES ($1, $2)`, [
    visitId,
    "ae3013eb-0f3d-47dc-bc9e-c464dca61cd3",
  ]);
  const oldEmId = await scalar(db, `SELECT public.start_schedule_emergency($1)`, [visitId]);
  const oldRow = (
    await q(db, `SELECT origin, status, started_at IS NOT NULL AS has_start FROM schedule_emergencies WHERE id=$1`, [
      oldEmId,
    ])
  ).rows[0];
  ok("start with members → from_schedule/in_progress", oldRow.origin === "from_schedule" && oldRow.status === "in_progress");
  ok("start with members sets started_at", oldRow.has_start === true);

  // start with 0 members → not_started（担当選択必須）
  const emptyVisit = await scalar(
    db,
    `INSERT INTO schedules (schedule_date, entry_type, customer_name, site_name)
     VALUES ('2026-12-16','visit','無人客先','無人現場') RETURNING id`
  );
  const emptyEm = await scalar(db, `SELECT public.start_schedule_emergency($1)`, [emptyVisit]);
  const emptyRow = (
    await q(db, `SELECT status, started_at, received_at IS NOT NULL AS has_recv FROM schedule_emergencies WHERE id=$1`, [
      emptyEm,
    ])
  ).rows[0];
  ok("start with 0 members → not_started", emptyRow.status === "not_started");
  ok("start with 0 members started_at null", emptyRow.started_at === null);
  ok("start sets received_at", emptyRow.has_recv === true);
  const emptyReceived = await scalar(
    db,
    `SELECT received_at::text FROM schedule_emergencies WHERE id=$1`,
    [emptyEm]
  );
  await q(db, `SELECT public.save_schedule_emergency($1, $2::jsonb, $3::uuid[])`, [
    emptyEm,
    JSON.stringify({ site_name: "編集しても受付は不変", customer_name: "依頼" }),
    [],
  ]);
  ok(
    "save does not change received_at",
    (await scalar(db, `SELECT received_at::text FROM schedule_emergencies WHERE id=$1`, [emptyEm])) ===
      emptyReceived
  );

  // office staff on parent is not inherited
  const officeVisit = await scalar(
    db,
    `INSERT INTO schedules (schedule_date, entry_type, site_name)
     VALUES ('2026-12-16','visit','事務所付き') RETURNING id`
  );
  await q(db, `INSERT INTO schedule_assignments (schedule_id, member_id) VALUES ($1, $2)`, [
    officeVisit,
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1",
  ]);
  const officeEm = await scalar(db, `SELECT public.start_schedule_emergency($1)`, [officeVisit]);
  ok(
    "office staff not inherited → not_started",
    (await scalar(db, `SELECT status FROM schedule_emergencies WHERE id=$1`, [officeEm])) === "not_started" &&
      (await scalar(
        db,
        `SELECT COUNT(*)::int FROM schedule_emergency_assignments WHERE emergency_id=$1`,
        [officeEm]
      )) === 0
  );

  // unreturn on not_started must stay not_started
  await q(db, `SELECT public.set_schedule_emergency_returned($1, false)`, [emptyEm]);
  ok(
    "unreturn on not_started keeps not_started",
    (await scalar(db, `SELECT status FROM schedule_emergencies WHERE id=$1`, [emptyEm])) === "not_started"
  );
  // 検証用の一時突発を片付け（シード2件を残す）
  await q(db, `SELECT public.cancel_schedule_emergency($1)`, [emptyEm]);
  await q(db, `SELECT public.cancel_schedule_emergency($1)`, [officeEm]);
  await q(db, `SELECT public.save_schedule_emergency($1, $2::jsonb, $3::uuid[])`, [
    oldEmId,
    JSON.stringify({ site_name: "旧突発先", customer_name: "依頼A" }),
    ["ae3013eb-0f3d-47dc-bc9e-c464dca61cd3"],
  ]);
  await q(db, `SELECT public.set_schedule_emergency_returned($1, true)`, [oldEmId]);
  ok(
    "old return works",
    (await scalar(db, `SELECT status FROM schedule_emergencies WHERE id=$1`, [oldEmId])) === "returned"
  );
  await q(db, `SELECT public.set_schedule_emergency_returned($1, false)`, [oldEmId]);
  ok(
    "old unreturn → in_progress",
    (await scalar(db, `SELECT status FROM schedule_emergencies WHERE id=$1`, [oldEmId])) === "in_progress"
  );
  // cancel from_schedule keeps parent
  await q(db, `SELECT public.cancel_schedule_emergency($1)`, [oldEmId]);
  ok(
    "from_schedule cancel keeps parent",
    (await scalar(db, `SELECT COUNT(*)::int FROM schedules WHERE id=$1`, [visitId])) === 1 &&
      (await scalar(db, `SELECT COUNT(*)::int FROM schedule_emergencies WHERE id=$1`, [oldEmId])) === 0
  );

  // --- new standalone flow ---
  const standId = await scalar(
    db,
    `SELECT public.create_standalone_emergency($1::jsonb, $2::uuid[])`,
    [
      JSON.stringify({
        schedule_date: "2026-12-15",
        customer_name: "新依頼",
        site_name: "新出頭先",
        equipment_name: "EQ-1",
        inspection_type: "修理",
        notes: "memo",
        case_owner: "塩田",
      }),
      ["f0021172-03c6-4f23-b642-1896a9736333"],
    ]
  );
  const stand = (
    await q(
      db,
      `SELECT e.origin, e.status, e.started_at, e.schedule_id, s.case_owner, s.site_name, s.customer_name
       FROM schedule_emergencies e JOIN schedules s ON s.id=e.schedule_id WHERE e.id=$1`,
      [standId]
    )
  ).rows[0];
  ok("standalone create status/origin", stand.origin === "standalone" && stand.status === "not_started");
  ok("standalone started_at null", stand.started_at === null);
  ok("standalone case_owner synced", stand.case_owner === "塩田");
  ok("standalone base fields synced", stand.site_name === "新出頭先" && stand.customer_name === "新依頼");

  // cannot return before begin
  let blocked = false;
  try {
    await q(db, `SELECT public.set_schedule_emergency_returned($1, true)`, [standId]);
  } catch {
    blocked = true;
  }
  ok("cannot return from not_started", blocked);

  // begin
  await q(db, `SELECT public.begin_schedule_emergency($1, $2::uuid[])`, [
    standId,
    ["f0021172-03c6-4f23-b642-1896a9736333", "ae3013eb-0f3d-47dc-bc9e-c464dca61cd3"],
  ]);
  ok(
    "begin → in_progress + started_at",
    (await scalar(db, `SELECT status FROM schedule_emergencies WHERE id=$1`, [standId])) === "in_progress" &&
      (await scalar(db, `SELECT started_at IS NOT NULL FROM schedule_emergencies WHERE id=$1`, [standId])) === true
  );

  // reject office staff
  let officeRejected = false;
  try {
    await q(db, `SELECT public.begin_schedule_emergency($1, $2::uuid[])`, [
      standId,
      ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"],
    ]);
  } catch {
    officeRejected = true;
  }
  ok("office staff member rejected", officeRejected);

  // in-progress save requires ≥1
  let zeroRejected = false;
  try {
    await q(db, `SELECT public.save_schedule_emergency($1, $2::jsonb, $3::uuid[])`, [
      standId,
      JSON.stringify({ notes: "x" }),
      [],
    ]);
  } catch {
    zeroRejected = true;
  }
  ok("in-progress save rejects 0 members", zeroRejected);

  // edit + sync
  await q(db, `SELECT public.save_schedule_emergency($1, $2::jsonb, $3::uuid[])`, [
    standId,
    JSON.stringify({
      site_name: "編集後現場",
      customer_name: "編集後依頼",
      equipment_name: "EQ-2",
      inspection_type: "点検",
      notes: "edited",
      case_owner: "衣笠",
    }),
    ["ae3013eb-0f3d-47dc-bc9e-c464dca61cd3"],
  ]);
  const synced = (
    await q(
      db,
      `SELECT s.site_name, s.customer_name, s.equipment_name, s.inspection_type, s.notes, s.case_owner,
              (SELECT COUNT(*)::int FROM schedule_assignments sa WHERE sa.schedule_id=s.id) AS asn
       FROM schedule_emergencies e JOIN schedules s ON s.id=e.schedule_id WHERE e.id=$1`,
      [standId]
    )
  ).rows[0];
  ok(
    "edit syncs base schedule",
    synced.site_name === "編集後現場" &&
      synced.customer_name === "編集後依頼" &&
      synced.equipment_name === "EQ-2" &&
      synced.inspection_type === "点検" &&
      synced.notes === "edited" &&
      synced.case_owner === "衣笠" &&
      synced.asn === 1
  );

  // unbegin
  await q(db, `SELECT public.unbegin_schedule_emergency($1)`, [standId]);
  const afterUnbegin = (
    await q(db, `SELECT status, started_at, origin FROM schedule_emergencies WHERE id=$1`, [standId])
  ).rows[0];
  ok(
    "unbegin → not_started, started_at null, origin kept",
    afterUnbegin.status === "not_started" &&
      afterUnbegin.started_at === null &&
      afterUnbegin.origin === "standalone"
  );
  ok(
    "unbegin keeps assignments",
    (await scalar(
      db,
      `SELECT COUNT(*)::int FROM schedule_emergency_assignments WHERE emergency_id=$1`,
      [standId]
    )) === 1
  );

  // begin again + return + unreturn
  await q(db, `SELECT public.begin_schedule_emergency($1, $2::uuid[])`, [
    standId,
    ["ae3013eb-0f3d-47dc-bc9e-c464dca61cd3"],
  ]);
  await q(db, `SELECT public.set_schedule_emergency_returned($1, true)`, [standId]);
  ok(
    "return → returned",
    (await scalar(db, `SELECT status FROM schedule_emergencies WHERE id=$1`, [standId])) === "returned"
  );
  await q(db, `SELECT public.set_schedule_emergency_returned($1, false)`, [standId]);
  ok(
    "unreturn → in_progress",
    (await scalar(db, `SELECT status FROM schedule_emergencies WHERE id=$1`, [standId])) === "in_progress"
  );

  const standScheduleId = stand.schedule_id;
  await q(db, `SELECT public.cancel_schedule_emergency($1)`, [standId]);
  ok(
    "standalone cancel deletes base+emergency",
    (await scalar(db, `SELECT COUNT(*)::int FROM schedule_emergencies WHERE id=$1`, [standId])) === 0 &&
      (await scalar(db, `SELECT COUNT(*)::int FROM schedules WHERE id=$1`, [standScheduleId])) === 0
  );

  // existing 2 still there
  ok(
    "existing 2 emergencies still present after flows",
    (await scalar(
      db,
      `SELECT COUNT(*)::int FROM schedule_emergencies WHERE id IN (
        'def3a7bb-7773-4329-b119-271cbaf67853',
        '8e458fbd-ce29-46e5-8577-b952d85c0375'
      )`
    )) === 2
  );

  // cancel unknown (existing open) keeps parent
  const parentA = "79524892-ec54-4368-b685-d3c151c37b64";
  const emA = "def3a7bb-7773-4329-b119-271cbaf67853";
  // use a clone to avoid destroying seed for later checks — recreate after
  const cloneVisit = await scalar(
    db,
    `INSERT INTO schedules (schedule_date, entry_type, customer_name, site_name)
     VALUES ('2026-12-20','visit','clone','現場X') RETURNING id`
  );
  const cloneEm = await scalar(db, `SELECT public.start_schedule_emergency($1)`, [cloneVisit]);
  // force origin unknown like legacy
  await q(db, `UPDATE schedule_emergencies SET origin='unknown' WHERE id=$1`, [cloneEm]);
  await q(db, `SELECT public.cancel_schedule_emergency($1)`, [cloneEm]);
  ok(
    "unknown cancel keeps parent schedule",
    (await scalar(db, `SELECT COUNT(*)::int FROM schedules WHERE id=$1`, [cloneVisit])) === 1
  );

  // orphan still present (036 did not delete it)
  ok(
    "orphan not deleted by 036",
    (await scalar(
      db,
      `SELECT COUNT(*)::int FROM schedules WHERE id='9e791167-49ac-42fc-9464-19918089226b'`
    )) === 1
  );

  // --- rollback ---
  await applySqlFile(db, "supabase/rollback/036_rollback.sql");
  ok(
    "rollback drops status column",
    (await scalar(db, `
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='schedule_emergencies' AND column_name='status'
      )
    `)) === false
  );
  ok(
    "rollback keeps emergency rows",
    (await scalar(db, "SELECT COUNT(*)::int FROM schedule_emergencies")) === 2
  );
  // old RPC works again
  const v2 = await scalar(
    db,
    `INSERT INTO schedules (schedule_date, entry_type, site_name) VALUES ('2026-12-21','visit','rb') RETURNING id`
  );
  const em2 = await scalar(db, `SELECT public.start_schedule_emergency($1)`, [v2]);
  ok("after rollback start works", typeof em2 === "string" && em2.length > 0);
  await q(db, `SELECT public.cancel_schedule_emergency($1)`, [em2]);

  // --- re-apply 036 ---
  await applySqlFile(db, "supabase/migrations/036_emergency_origin_and_start.sql");
  ok(
    "re-apply 036 ok",
    (await scalar(db, `
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='schedule_emergencies' AND column_name='origin'
      )
    `)) === true
  );
  ok(
    "re-apply preserves 2 emergencies",
    (await scalar(db, "SELECT COUNT(*)::int FROM schedule_emergencies")) === 2
  );
  ok(
    "re-apply backfill status again",
    (await scalar(
      db,
      `SELECT COUNT(*)::int FROM schedule_emergencies WHERE status IN ('in_progress','returned')`
    )) === 2
  );

  // series guard on standalone cancel
  const seriesStand = await scalar(
    db,
    `SELECT public.create_standalone_emergency($1::jsonb, $2::uuid[])`,
    [JSON.stringify({ site_name: "series-test", customer_name: "c" }), []]
  );
  const seriesSched = await scalar(
    db,
    `SELECT schedule_id FROM schedule_emergencies WHERE id=$1`,
    [seriesStand]
  );
  await q(db, `UPDATE schedules SET series_id = gen_random_uuid() WHERE id=$1`, [seriesSched]);
  let seriesBlocked = false;
  try {
    await q(db, `SELECT public.cancel_schedule_emergency($1)`, [seriesStand]);
  } catch {
    seriesBlocked = true;
  }
  ok("standalone with series_id refuses delete", seriesBlocked);
  ok(
    "series standalone base still exists",
    (await scalar(db, `SELECT COUNT(*)::int FROM schedules WHERE id=$1`, [seriesSched])) === 1
  );

  console.log(`\n=== Summary: ${results.length} assertions, all passed ===`);
}

main().catch((err) => {
  console.error("\nVERIFICATION FAILED:", err.message);
  console.error(err);
  process.exit(1);
});
