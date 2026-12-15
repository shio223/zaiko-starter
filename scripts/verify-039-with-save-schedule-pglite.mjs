/**
 * 039 + 既存 save_schedule を PGlite 上で結合検証（本番書き込みなし）
 *
 *   node scripts/verify-039-with-save-schedule-pglite.mjs
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

let failed = 0;
function pass(msg) {
  console.log("PASS:", msg);
}
function fail(msg) {
  failed += 1;
  console.error("FAIL:", msg);
}

async function expectReject(fn, label, needle) {
  try {
    await fn();
    fail(`${label}: expected reject`);
  } catch (e) {
    const text = String(e?.message || e);
    if (needle && !text.includes(needle)) {
      fail(`${label}: wrong error: ${text}`);
    } else {
      pass(label);
    }
  }
}

async function main() {
  const pg = new PGlite();
  const root = process.cwd();

  // Minimal schema approximating production (016/017/022/034 essentials)
  await pg.exec(`
    DO $$ BEGIN
      CREATE ROLE anon NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
    DO $$ BEGIN
      CREATE ROLE authenticated NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
    DO $$ BEGIN
      CREATE ROLE service_role NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION public.zaiko_web_update_updated_at_column()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN NEW.updated_at = NOW(); RETURN NEW; END; $$;

    CREATE TABLE public.schedule_members (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      display_order INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.schedules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      schedule_date DATE NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'visit',
      customer_name TEXT NOT NULL DEFAULT '',
      site_name TEXT NOT NULL DEFAULT '',
      equipment_name TEXT NOT NULL DEFAULT '',
      inspection_type TEXT NOT NULL DEFAULT '',
      equipment_name_2 TEXT NOT NULL DEFAULT '',
      inspection_type_2 TEXT NOT NULL DEFAULT '',
      equipment2_member_ids UUID[] NOT NULL DEFAULT '{}',
      start_time TIME NULL,
      end_time TIME NULL,
      notes TEXT NOT NULL DEFAULT '',
      red_note TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'manual',
      source_id TEXT NULL,
      returned_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE public.schedule_assignments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      schedule_id UUID NOT NULL REFERENCES public.schedules(id) ON DELETE CASCADE,
      member_id UUID NOT NULL REFERENCES public.schedule_members(id) ON DELETE RESTRICT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (schedule_id, member_id)
    );

    -- Existing save_schedule (022-shaped, simplified but same assignment sync)
    CREATE OR REPLACE FUNCTION public.save_schedule(
      p_id UUID,
      p_schedule JSONB,
      p_member_ids UUID[]
    ) RETURNS UUID
    LANGUAGE plpgsql
    SECURITY INVOKER
    AS $$
    DECLARE
      v_id UUID;
      v_member_ids UUID[] := COALESCE(p_member_ids, ARRAY[]::UUID[]);
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO schedules (
          schedule_date, entry_type, customer_name, site_name,
          equipment_name, inspection_type, start_time, end_time, notes, red_note,
          source_type, source_id
        ) VALUES (
          (p_schedule->>'schedule_date')::DATE,
          COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit'),
          btrim(COALESCE(p_schedule->>'customer_name', '')),
          btrim(COALESCE(p_schedule->>'site_name', '')),
          btrim(COALESCE(p_schedule->>'equipment_name', '')),
          btrim(COALESCE(p_schedule->>'inspection_type', '')),
          NULLIF(p_schedule->>'start_time', '')::TIME,
          NULLIF(p_schedule->>'end_time', '')::TIME,
          COALESCE(p_schedule->>'notes', ''),
          btrim(COALESCE(p_schedule->>'red_note', '')),
          'manual',
          NULL
        ) RETURNING id INTO v_id;
      ELSE
        UPDATE schedules SET
          schedule_date = (p_schedule->>'schedule_date')::DATE,
          entry_type = COALESCE(NULLIF(p_schedule->>'entry_type', ''), 'visit'),
          customer_name = btrim(COALESCE(p_schedule->>'customer_name', '')),
          site_name = CASE WHEN p_schedule ? 'site_name'
            THEN btrim(COALESCE(p_schedule->>'site_name', '')) ELSE site_name END,
          equipment_name = btrim(COALESCE(p_schedule->>'equipment_name', '')),
          inspection_type = btrim(COALESCE(p_schedule->>'inspection_type', '')),
          start_time = NULLIF(p_schedule->>'start_time', '')::TIME,
          end_time = NULLIF(p_schedule->>'end_time', '')::TIME,
          notes = COALESCE(p_schedule->>'notes', ''),
          red_note = CASE WHEN p_schedule ? 'red_note'
            THEN btrim(COALESCE(p_schedule->>'red_note', '')) ELSE red_note END
        WHERE id = p_id
        RETURNING id INTO v_id;
        IF v_id IS NULL THEN
          RAISE EXCEPTION 'schedule not found: %', p_id USING ERRCODE = 'P0002';
        END IF;
      END IF;

      DELETE FROM schedule_assignments
      WHERE schedule_id = v_id AND NOT (member_id = ANY (v_member_ids));

      INSERT INTO schedule_assignments (schedule_id, member_id)
      SELECT v_id, m.member_id
      FROM (SELECT DISTINCT unnest(v_member_ids) AS member_id) AS m
      ON CONFLICT (schedule_id, member_id) DO NOTHING;

      RETURN v_id;
    END;
    $$;
  `);

  const migration = readFileSync(
    join(root, "supabase/migrations/039_schedule_equipment_units.sql"),
    "utf8"
  );
  await pg.exec(migration);
  pass("039 migration applied on PGlite with save_schedule present");

  const field = (
    await pg.query(
      `INSERT INTO schedule_members (name, display_order) VALUES ('現場太郎', 1) RETURNING id`
    )
  ).rows[0].id;
  const office = (
    await pg.query(
      `INSERT INTO schedule_members (name, display_order) VALUES ('衣笠', 2) RETURNING id`
    )
  ).rows[0].id;
  const inactive = (
    await pg.query(
      `INSERT INTO schedule_members (name, display_order, is_active) VALUES ('退職者', 3, false) RETURNING id`
    )
  ).rows[0].id;

  // 1) atomic save with 3 units + common member
  const units3 = JSON.stringify([
    { unit_index: 1, equipment_name: "A", inspection_type: "1年", member_ids: [] },
    { unit_index: 2, equipment_name: "B", inspection_type: "2年", member_ids: [field] },
    { unit_index: 3, equipment_name: "C", inspection_type: "3年", member_ids: [] },
  ]);
  const sid = (
    await pg.query(
      `SELECT save_schedule_with_equipment_units(
        NULL,
        jsonb_build_object(
          'schedule_date','2026-12-20',
          'entry_type','visit',
          'customer_name','依頼者',
          'site_name','現場',
          'equipment_name','WRONG',
          'inspection_type','WRONG',
          'notes',''
        ),
        ARRAY[$1]::uuid[],
        $2::jsonb
      ) AS id`,
      [field, units3]
    )
  ).rows[0].id;

  const row = (
    await pg.query(
      `SELECT equipment_name, inspection_type, equipment_name_2, inspection_type_2, equipment2_member_ids
       FROM schedules WHERE id = $1`,
      [sid]
    )
  ).rows[0];
  if (row.equipment_name === "A" && row.inspection_type === "1年" && row.equipment_name_2 === "B") {
    pass("unit1/2 synced to legacy columns via atomic save");
  } else {
    fail(`legacy sync mismatch ${JSON.stringify(row)}`);
  }

  const unitCount = (
    await pg.query(
      `SELECT COUNT(*)::int AS n, MAX(unit_index)::int AS mx FROM schedule_equipment_units WHERE schedule_id = $1`,
      [sid]
    )
  ).rows[0];
  if (unitCount.n === 3 && unitCount.mx === 3) pass("3 units stored");
  else fail(`unit count ${JSON.stringify(unitCount)}`);

  const assignCount = (
    await pg.query(
      `SELECT COUNT(*)::int AS n FROM schedule_assignments WHERE schedule_id = $1 AND member_id = $2`,
      [sid, field]
    )
  ).rows[0].n;
  if (assignCount === 1) pass("common member kept via save_schedule");
  else fail("common member missing");

  // 2) legacy clear of equipment_name_2 with 3+ units must reject and keep units
  await expectReject(
    () =>
      pg.query(
        `UPDATE schedules SET equipment_name_2 = '', inspection_type_2 = '', equipment2_member_ids = '{}' WHERE id = $1`,
        [sid]
      ),
    "legacy reduction with 3+ units rejected",
    "cannot reduce equipment units via legacy"
  );
  const still3 = (
    await pg.query(
      `SELECT COUNT(*)::int AS n FROM schedule_equipment_units WHERE schedule_id = $1`,
      [sid]
    )
  ).rows[0].n;
  if (still3 === 3) pass("3+ units preserved after rejected legacy clear");
  else fail(`units lost after reject: ${still3}`);

  // 3) new UI explicit reduction 3→1 via save_schedule_with_equipment_units
  //    （save_schedule が先に走っても旧トリガーが正規削減を拒否しないこと）
  await pg.query(
    `SELECT save_schedule_with_equipment_units(
      $1,
      jsonb_build_object(
        'schedule_date','2026-12-20',
        'entry_type','visit',
        'customer_name','依頼者',
        'site_name','現場',
        'equipment_name','ONLY',
        'inspection_type','点',
        'notes',''
      ),
      ARRAY[$2]::uuid[],
      '[{"unit_index":1,"equipment_name":"ONLY","inspection_type":"点","member_ids":[]}]'::jsonb
    )`,
    [sid, field]
  );
  const afterReduce = (
    await pg.query(
      `SELECT COUNT(*)::int AS n, (SELECT equipment_name FROM schedules WHERE id = $1) AS n1,
              (SELECT equipment_name_2 FROM schedules WHERE id = $1) AS n2
       FROM schedule_equipment_units WHERE schedule_id = $1`,
      [sid]
    )
  ).rows[0];
  if (afterReduce.n === 1 && afterReduce.n1 === "ONLY" && afterReduce.n2 === "") {
    pass("save_schedule_with_equipment_units: 3→1 reduction succeeds");
  } else {
    fail(`3→1 reduce failed ${JSON.stringify(afterReduce)}`);
  }

  // 3b) 5→2 via atomic save (same path as new UI)
  const units5 = JSON.stringify([
    { unit_index: 1, equipment_name: "U1", inspection_type: "t1", member_ids: [] },
    { unit_index: 2, equipment_name: "U2", inspection_type: "t2", member_ids: [] },
    { unit_index: 3, equipment_name: "U3", inspection_type: "t3", member_ids: [] },
    { unit_index: 4, equipment_name: "U4", inspection_type: "t4", member_ids: [] },
    { unit_index: 5, equipment_name: "U5", inspection_type: "t5", member_ids: [] },
  ]);
  await pg.query(
    `SELECT save_schedule_with_equipment_units(
      $1,
      jsonb_build_object(
        'schedule_date','2026-12-20','entry_type','visit','customer_name','依頼者',
        'site_name','現場','equipment_name','U1','inspection_type','t1','notes',''
      ),
      ARRAY[$2]::uuid[],
      $3::jsonb
    )`,
    [sid, field, units5]
  );
  const units2 = JSON.stringify([
    { unit_index: 1, equipment_name: "U1b", inspection_type: "t1b", member_ids: [] },
    { unit_index: 2, equipment_name: "U2b", inspection_type: "t2b", member_ids: [field] },
  ]);
  await pg.query(
    `SELECT save_schedule_with_equipment_units(
      $1,
      jsonb_build_object(
        'schedule_date','2026-12-20','entry_type','visit','customer_name','依頼者',
        'site_name','現場','equipment_name','U1b','inspection_type','t1b','notes',''
      ),
      ARRAY[$2]::uuid[],
      $3::jsonb
    )`,
    [sid, field, units2]
  );
  const after5to2 = (
    await pg.query(
      `SELECT COUNT(*)::int AS n,
              (SELECT equipment_name FROM schedules WHERE id = $1) AS n1,
              (SELECT equipment_name_2 FROM schedules WHERE id = $1) AS n2,
              (SELECT MAX(unit_index)::int FROM schedule_equipment_units WHERE schedule_id = $1) AS mx
       FROM schedule_equipment_units WHERE schedule_id = $1`,
      [sid]
    )
  ).rows[0];
  if (
    after5to2.n === 2 &&
    after5to2.mx === 2 &&
    after5to2.n1 === "U1b" &&
    after5to2.n2 === "U2b"
  ) {
    pass("save_schedule_with_equipment_units: 5→2 reduction succeeds");
  } else {
    fail(`5→2 reduce failed ${JSON.stringify(after5to2)}`);
  }

  // 3c) 旧トリガー単体は依然として 3+ の旧形式削減を拒否
  await pg.query(
    `SELECT replace_schedule_equipment_units(ARRAY[$1]::uuid[], $2::jsonb)`,
    [sid, units5]
  );
  await expectReject(
    () =>
      pg.query(
        `UPDATE schedules SET equipment_name_2 = '', inspection_type_2 = '', equipment2_member_ids = '{}' WHERE id = $1`,
        [sid]
      ),
    "legacy trigger still rejects 3+ reduce without new UI path",
    "cannot reduce equipment units via legacy"
  );

  // 4) restore 4 units then legacy update of unit1 name only keeps extras
  const units4 = JSON.stringify([
    { unit_index: 1, equipment_name: "A1", inspection_type: "t1", member_ids: [] },
    { unit_index: 2, equipment_name: "A2", inspection_type: "t2", member_ids: [] },
    { unit_index: 3, equipment_name: "A3", inspection_type: "t3", member_ids: [] },
    { unit_index: 4, equipment_name: "A4", inspection_type: "t4", member_ids: [] },
  ]);
  await pg.query(
    `SELECT replace_schedule_equipment_units(ARRAY[$1]::uuid[], $2::jsonb)`,
    [sid, units4]
  );
  await pg.query(`UPDATE schedules SET equipment_name = 'A1x', inspection_type = 't1x' WHERE id = $1`, [
    sid,
  ]);
  const kept = (
    await pg.query(
      `SELECT COUNT(*)::int AS n FROM schedule_equipment_units WHERE schedule_id = $1`,
      [sid]
    )
  ).rows[0].n;
  const u1 = (
    await pg.query(
      `SELECT equipment_name, inspection_type FROM schedule_equipment_units WHERE schedule_id = $1 AND unit_index = 1`,
      [sid]
    )
  ).rows[0];
  if (kept === 4 && u1.equipment_name === "A1x" && u1.inspection_type === "t1x") {
    pass("legacy unit1 update syncs and keeps 4 units");
  } else {
    fail(`unit1 sync/keep failed kept=${kept} u1=${JSON.stringify(u1)}`);
  }

  // 5) invalid member / office new assign
  await expectReject(
    () =>
      pg.query(
        `SELECT replace_schedule_equipment_units(
          ARRAY[$1]::uuid[],
          jsonb_build_array(
            jsonb_build_object('unit_index',1,'equipment_name','X','inspection_type','','member_ids', jsonb_build_array()),
            jsonb_build_object('unit_index',2,'equipment_name','Y','inspection_type','','member_ids', jsonb_build_array($2::text))
          )
        )`,
        [sid, office]
      ),
    "office staff new equipment assign rejected",
    "inactive or office staff"
  );

  await expectReject(
    () =>
      pg.query(
        `SELECT replace_schedule_equipment_units(
          ARRAY[$1]::uuid[],
          jsonb_build_array(
            jsonb_build_object('unit_index',1,'equipment_name','X','inspection_type','','member_ids', jsonb_build_array()),
            jsonb_build_object('unit_index',2,'equipment_name','Y','inspection_type','','member_ids', jsonb_build_array($2::text))
          )
        )`,
        [sid, inactive]
      ),
    "inactive member new assign rejected",
    "inactive or office staff"
  );

  // 6) non-consecutive rejected
  await expectReject(
    () =>
      pg.query(
        `SELECT replace_schedule_equipment_units(
          ARRAY[$1]::uuid[],
          '[{"unit_index":1,"equipment_name":"A","inspection_type":"","member_ids":[]},
            {"unit_index":3,"equipment_name":"C","inspection_type":"","member_ids":[]}]'::jsonb
        )`,
        [sid]
      ),
    "non-consecutive unit_index rejected",
    "consecutive"
  );

  // 7) non-visit cannot keep units; atomic path clears
  const officeId = (
    await pg.query(
      `SELECT save_schedule_with_equipment_units(
        $1,
        jsonb_build_object(
          'schedule_date','2026-12-20',
          'entry_type','office',
          'customer_name','',
          'site_name','',
          'equipment_name','',
          'inspection_type','',
          'notes',''
        ),
        ARRAY[]::uuid[],
        NULL
      ) AS id`,
      [sid]
    )
  ).rows[0].id;
  const none = (
    await pg.query(
      `SELECT COUNT(*)::int AS n FROM schedule_equipment_units WHERE schedule_id = $1`,
      [officeId]
    )
  ).rows[0].n;
  if (none === 0) pass("non-visit clears equipment units atomically");
  else fail(`non-visit still has units ${none}`);

  // 8) failed replace after validate does not delete (recreate visit with 2 units, then bad 2nd call)
  const sid2 = (
    await pg.query(
      `SELECT save_schedule_with_equipment_units(
        NULL,
        jsonb_build_object(
          'schedule_date','2026-12-21',
          'entry_type','visit',
          'customer_name','C',
          'site_name','S',
          'equipment_name','E1',
          'inspection_type','T1',
          'notes',''
        ),
        ARRAY[$1]::uuid[],
        '[{"unit_index":1,"equipment_name":"E1","inspection_type":"T1","member_ids":[]},
          {"unit_index":2,"equipment_name":"E2","inspection_type":"T2","member_ids":[]}]'::jsonb
      ) AS id`,
      [field]
    )
  ).rows[0].id;
  await expectReject(
    () =>
      pg.query(
        `SELECT replace_schedule_equipment_units(
          ARRAY[$1]::uuid[],
          '[{"unit_index":1,"equipment_name":"E1","inspection_type":"T1","member_ids":[]},
            {"unit_index":2,"equipment_name":"","inspection_type":"T2","member_ids":[]}]'::jsonb
        )`,
        [sid2]
      ),
    "invalid replace rejected before delete",
    "equipment_name required"
  );
  const still2 = (
    await pg.query(
      `SELECT COUNT(*)::int AS n FROM schedule_equipment_units WHERE schedule_id = $1`,
      [sid2]
    )
  ).rows[0].n;
  if (still2 === 2) pass("failed replace left existing units intact");
  else fail(`units damaged after failed replace: ${still2}`);

  // 9) multi-day style: two atomic saves; second fails validation → first remains complete
  const d1 = (
    await pg.query(
      `SELECT save_schedule_with_equipment_units(
        NULL,
        jsonb_build_object('schedule_date','2026-12-22','entry_type','visit','customer_name','C','site_name','S','equipment_name','D1','inspection_type','','notes',''),
        ARRAY[$1]::uuid[],
        '[{"unit_index":1,"equipment_name":"D1","inspection_type":"","member_ids":[]}]'::jsonb
      ) AS id`,
      [field]
    )
  ).rows[0].id;
  await expectReject(
    () =>
      pg.query(
        `SELECT save_schedule_with_equipment_units(
          NULL,
          jsonb_build_object('schedule_date','2026-12-23','entry_type','visit','customer_name','C','site_name','S','equipment_name','D2','inspection_type','','notes',''),
          ARRAY[$1]::uuid[],
          '[{"unit_index":1,"equipment_name":"D2","inspection_type":"","member_ids":[]},
            {"unit_index":3,"equipment_name":"D3","inspection_type":"","member_ids":[]}]'::jsonb
        )`,
        [field]
      ),
    "multi-day second day invalid units rejected",
    "consecutive"
  );
  const d1ok = (
    await pg.query(
      `SELECT s.equipment_name, (SELECT COUNT(*)::int FROM schedule_equipment_units u WHERE u.schedule_id = s.id) AS n
       FROM schedules s WHERE s.id = $1`,
      [d1]
    )
  ).rows[0];
  if (d1ok.equipment_name === "D1" && d1ok.n === 1) {
    pass("multi-day: first day remains complete after second day failure");
  } else {
    fail(`multi-day partial damage ${JSON.stringify(d1ok)}`);
  }

  console.log(`\n=== Summary: ${failed === 0 ? "all passed" : failed + " failed"} ===`);
  await pg.close();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("FAIL fatal", e);
  process.exit(1);
});
