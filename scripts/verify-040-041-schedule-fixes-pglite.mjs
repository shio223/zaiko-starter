/**
 * 040（WHERE 付き DELETE）と 041（工場作業）、日別担当のローカル検証。
 * 本番には接続しない。
 *
 *   node --experimental-strip-types scripts/verify-040-041-schedule-fixes-pglite.mjs
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  assigneesForSeriesDay,
  equipmentUnitsForSeriesDay,
} from "../src/lib/schedule/series-day-assignees.ts";

let failed = 0;
function pass(msg) {
  console.log("PASS:", msg);
}
function fail(msg) {
  failed += 1;
  console.error("FAIL:", msg);
}

function assert(cond, msg) {
  if (cond) pass(msg);
  else fail(msg);
}

async function main() {
  const root = process.cwd();
  const legacy = readFileSync(join(root, "scripts/verify-039-with-save-schedule-pglite.mjs"), "utf8");
  const schemaStart = legacy.indexOf("await pg.exec(`") + "await pg.exec(`".length;
  const schemaEnd = legacy.indexOf("`);\n\n  const migration");
  if (schemaStart < 0 || schemaEnd < 0) throw new Error("could not reuse 039 local schema");

  const day1 = assigneesForSeriesDay({
    visit: true,
    sameDate: false,
    anchor: false,
    submittedMemberIds: ["a"],
    existingMemberIds: ["b"],
  });
  assert(day1.length === 0, "new visit series day starts with no assignees");
  const kept = assigneesForSeriesDay({
    visit: true,
    sameDate: true,
    anchor: false,
    submittedMemberIds: ["a"],
    existingMemberIds: ["b"],
  });
  assert(kept.join() === "b", "other day keeps its assignees");
  const anchor = assigneesForSeriesDay({
    visit: true,
    sameDate: true,
    anchor: true,
    submittedMemberIds: [],
    existingMemberIds: ["b"],
  });
  assert(anchor.length === 0, "opened day can be cleared");
  const moved = assigneesForSeriesDay({
    visit: true,
    sameDate: false,
    anchor: false,
    submittedMemberIds: ["a"],
    existingMemberIds: ["yesterday"],
  });
  assert(moved.length === 0, "reused row from another date does not carry assignees");
  const units = equipmentUnitsForSeriesDay({
    visit: true,
    sameDate: true,
    anchor: false,
    submitted: [
      { unit_index: 1, equipment_name: "NEW", inspection_type: "点", member_ids: ["a"] },
      { unit_index: 2, equipment_name: "N2", inspection_type: "点", member_ids: ["a"] },
    ],
    existingUnits: [
      { unit_index: 1, equipment_name: "OLD", inspection_type: "点", member_ids: ["b"] },
      { unit_index: 2, equipment_name: "O2", inspection_type: "点", member_ids: ["c"] },
    ],
  });
  assert(
    units[0].equipment_name === "NEW" &&
      units[0].member_ids.join() === "b" &&
      units[1].member_ids.join() === "c",
    "other day keeps unit assignees while equipment name updates"
  );

  const route = readFileSync(join(root, "src/app/api/bff/schedules/save/route.ts"), "utf8");
  assert(!route.includes("syncSeriesMembers"), "save route no longer copies assignees across a series");
  assert(route.includes("assigneesForSeriesDay"), "save route decides assignees per day");
  const board = readFileSync(join(root, "src/components/schedule/TodayBoard.tsx"), "utf8");
  assert(!board.includes("onStartEmergency"), "visit return column no longer starts an emergency");
  assert(board.includes("工場作業"), "factory work label is on the board");
  assert(!board.includes("未定"), "unset assignees are blank on the board");
  const ticket = readFileSync(join(root, "src/components/schedule/ScheduleTicket.tsx"), "utf8");
  assert(!ticket.includes("未定"), "unset assignees are blank on the month card");

  const pg = new PGlite();
  await pg.exec(legacy.slice(schemaStart, schemaEnd));
  await pg.exec(`ALTER TABLE public.schedules ADD COLUMN IF NOT EXISTS is_tentative BOOLEAN NOT NULL DEFAULT FALSE;`);
  await pg.exec(readFileSync(join(root, "supabase/migrations/039_schedule_equipment_units.sql"), "utf8"));
  pass("039 applied on local DB");

  const before = (
    await pg.query(
      `SELECT position('DELETE FROM _zaiko_prev_unit_members;' IN p.prosrc) AS bare
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'replace_schedule_equipment_units'`
    )
  ).rows[0].bare;
  assert(Number(before) > 0, "039 function still has the WHERE-less DELETE before 040");

  let reproduced = false;
  try {
    await pg.query(`
      DO $$
      DECLARE src text;
      BEGIN
        SELECT p.prosrc INTO src
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'replace_schedule_equipment_units';
        IF position('DELETE FROM _zaiko_prev_unit_members;' IN src) > 0 THEN
          RAISE EXCEPTION 'DELETE requires a WHERE clause';
        END IF;
      END $$;
    `);
  } catch (error) {
    reproduced = String(error?.message || error).includes("DELETE requires a WHERE clause");
  }
  assert(reproduced, "local check reproduces DELETE requires a WHERE clause");

  await pg.exec(readFileSync(join(root, "supabase/migrations/040_fix_equipment_unit_delete_where.sql"), "utf8"));
  pass("040 applied without re-running 039 backfill");

  const after = (
    await pg.query(
      `SELECT
         position('DELETE FROM _zaiko_prev_unit_members WHERE schedule_id IS NOT NULL' IN p.prosrc) AS guarded,
         position('DELETE FROM _zaiko_prev_unit_members;' IN p.prosrc) AS bare
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'replace_schedule_equipment_units'`
    )
  ).rows[0];
  assert(Number(after.guarded) > 0 && Number(after.bare) === 0, "040 DELETE has a WHERE clause");

  const memberA = (await pg.query(`INSERT INTO schedule_members (name, display_order) VALUES ('山田', 1) RETURNING id`)).rows[0].id;
  const memberB = (await pg.query(`INSERT INTO schedule_members (name, display_order) VALUES ('佐藤', 2) RETURNING id`)).rows[0].id;

  async function saveVisit(id, date, members, units, notes = "") {
    const payload = {
      schedule_date: date,
      entry_type: "visit",
      customer_name: "依頼者",
      site_name: "現場",
      equipment_name: units[0]?.equipment_name ?? "",
      inspection_type: units[0]?.inspection_type ?? "",
      notes,
    };
    const row = await pg.query(
      `SELECT save_schedule_with_equipment_units($1, $2::jsonb, $3::uuid[], $4::jsonb) AS id`,
      [id, JSON.stringify(payload), members, JSON.stringify(units)]
    );
    return row.rows[0].id;
  }

  const one = [{ unit_index: 1, equipment_name: "U1", inspection_type: "点", member_ids: [] }];
  const two = [
    { unit_index: 1, equipment_name: "U1", inspection_type: "点", member_ids: [] },
    { unit_index: 2, equipment_name: "U2", inspection_type: "点", member_ids: [memberB] },
  ];
  const three = [
    ...two,
    { unit_index: 3, equipment_name: "U3", inspection_type: "点", member_ids: [memberA] },
  ];

  const id1 = await saveVisit(null, "2026-12-16", [memberA], one);
  await pg.query(`UPDATE schedules SET returned_at = '2026-12-16T08:00:00Z', is_tentative = TRUE WHERE id = $1`, [id1]);
  const beforeCounts = await pg.query(
    `SELECT
       (SELECT COUNT(*)::int FROM schedules) AS schedules,
       (SELECT COUNT(*)::int FROM schedule_assignments WHERE schedule_id = $1) AS assigns,
       (SELECT COUNT(*)::int FROM schedule_equipment_units WHERE schedule_id = $1) AS units,
       (SELECT returned_at IS NOT NULL FROM schedules WHERE id = $1) AS returned`,
    [id1]
  );
  await saveVisit(id1, "2026-12-16", [memberA], one, "確定");
  await pg.query(`UPDATE schedules SET is_tentative = FALSE WHERE id = $1`, [id1]);
  const afterConfirm = (
    await pg.query(
      `SELECT
         (SELECT COUNT(*)::int FROM schedule_assignments WHERE schedule_id = $1) AS assigns,
         (SELECT COUNT(*)::int FROM schedule_equipment_units WHERE schedule_id = $1) AS units,
         (SELECT equipment_name FROM schedules WHERE id = $1) AS name,
         (SELECT returned_at IS NOT NULL FROM schedules WHERE id = $1) AS returned,
         (SELECT is_tentative FROM schedules WHERE id = $1) AS tentative,
         (SELECT notes FROM schedules WHERE id = $1) AS notes`,
      [id1]
    )
  ).rows[0];
  assert(
    beforeCounts.rows[0].assigns === 1 &&
      afterConfirm.assigns === 1 &&
      afterConfirm.units === 1 &&
      afterConfirm.name === "U1" &&
      afterConfirm.returned === true &&
      afterConfirm.tentative === false &&
      afterConfirm.notes === "確定",
    "tentative confirm keeps assignee, 1 unit, and return time"
  );

  await saveVisit(id1, "2026-12-16", [memberA], two);
  const twoCount = (await pg.query(`SELECT COUNT(*)::int AS n FROM schedule_equipment_units WHERE schedule_id = $1`, [id1])).rows[0].n;
  const twoMembers = (
    await pg.query(`SELECT member_ids FROM schedule_equipment_units WHERE schedule_id = $1 AND unit_index = 2`, [id1])
  ).rows[0].member_ids;
  assert(twoCount === 2 && twoMembers.includes(memberB), "2 units save keeps unit assignee");
  const returnedStill = (await pg.query(`SELECT returned_at IS NOT NULL AS r FROM schedules WHERE id = $1`, [id1])).rows[0].r;
  assert(returnedStill === true, "editing units does not clear return time");

  await saveVisit(id1, "2026-12-16", [memberA], three);
  const threeCount = (await pg.query(`SELECT COUNT(*)::int AS n FROM schedule_equipment_units WHERE schedule_id = $1`, [id1])).rows[0].n;
  assert(threeCount === 3, "3 or more units save");

  await pg.exec(`
    BEGIN;
    SELECT replace_schedule_equipment_units(
      ARRAY['${id1}']::uuid[],
      '[{"unit_index":1,"equipment_name":"U1","inspection_type":"点","member_ids":[]}]'::jsonb
    );
    SELECT replace_schedule_equipment_units(
      ARRAY['${id1}']::uuid[],
      '[{"unit_index":1,"equipment_name":"U1","inspection_type":"点","member_ids":[]},{"unit_index":2,"equipment_name":"U2","inspection_type":"点","member_ids":["${memberB}"]}]'::jsonb
    );
    COMMIT;
  `);
  const twice = (await pg.query(`SELECT COUNT(*)::int AS n FROM schedule_equipment_units WHERE schedule_id = $1`, [id1])).rows[0].n;
  assert(twice === 2, "temp table DELETE WHERE can run twice in one transaction");

  const id2 = await saveVisit(null, "2026-12-17", [memberB], [
    { unit_index: 1, equipment_name: "DAY2", inspection_type: "点", member_ids: [memberA] },
  ]);
  await saveVisit(id1, "2026-12-16", [memberA], [
    { unit_index: 1, equipment_name: "DAY1-EDIT", inspection_type: "点", member_ids: [] },
  ]);
  const day2Assign = (
    await pg.query(`SELECT member_id FROM schedule_assignments WHERE schedule_id = $1`, [id2])
  ).rows.map((row) => row.member_id);
  const day2Unit = (
    await pg.query(`SELECT member_ids, equipment_name FROM schedule_equipment_units WHERE schedule_id = $1 AND unit_index = 1`, [id2])
  ).rows[0];
  const day1Assign = (
    await pg.query(`SELECT member_id FROM schedule_assignments WHERE schedule_id = $1`, [id1])
  ).rows.map((row) => row.member_id);
  assert(
    day2Assign.includes(memberB) &&
      day2Unit.equipment_name === "DAY2" &&
      day2Unit.member_ids.includes(memberA) &&
      day1Assign.includes(memberA),
    "editing one date does not change the other date's assignees or equipment"
  );

  const schedulesBefore = (await pg.query(`SELECT COUNT(*)::int AS n FROM schedules`)).rows[0].n;
  const returnedBefore = (await pg.query(`SELECT COUNT(*)::int AS n FROM schedules WHERE returned_at IS NOT NULL`)).rows[0].n;
  await pg.exec(readFileSync(join(root, "supabase/migrations/041_schedule_factory_work.sql"), "utf8"));
  const schedulesAfter = (await pg.query(`SELECT COUNT(*)::int AS n FROM schedules`)).rows[0].n;
  const returnedAfter = (await pg.query(`SELECT COUNT(*)::int AS n FROM schedules WHERE returned_at IS NOT NULL`)).rows[0].n;
  assert(
    schedulesBefore === schedulesAfter && returnedBefore === returnedAfter,
    "041 does not drop schedules or return times"
  );

  await pg.query(`UPDATE schedules SET is_factory_work = TRUE, returned_at = NULL WHERE id = $1`, [id2]);
  const factory = (await pg.query(`SELECT is_factory_work, returned_at FROM schedules WHERE id = $1`, [id2])).rows[0];
  assert(factory.is_factory_work === true && factory.returned_at === null, "factory work stores without a time");

  await pg.query(`UPDATE schedules SET returned_at = NOW() WHERE id = $1`, [id2]);
  const back = (await pg.query(`SELECT is_factory_work, returned_at IS NOT NULL AS returned FROM schedules WHERE id = $1`, [id2])).rows[0];
  assert(back.is_factory_work === false && back.returned === true, "marking returned clears factory work");

  await pg.query(`UPDATE schedules SET is_factory_work = TRUE, returned_at = NULL WHERE id = $1`, [id2]);
  await pg.query(`UPDATE schedules SET is_factory_work = FALSE WHERE id = $1`, [id2]);
  const cancelled = (await pg.query(`SELECT is_factory_work, returned_at FROM schedules WHERE id = $1`, [id2])).rows[0];
  assert(cancelled.is_factory_work === false && cancelled.returned_at === null, "factory work can be cancelled");

  await pg.query(`UPDATE schedules SET is_factory_work = TRUE WHERE id = $1`, [id2]);
  await pg.query(`UPDATE schedules SET schedule_date = '2026-12-18' WHERE id = $1`, [id2]);
  const movedFlag = (await pg.query(`SELECT is_factory_work FROM schedules WHERE id = $1`, [id2])).rows[0].is_factory_work;
  assert(movedFlag === false, "changing the date clears factory work");
  const otherUntouched = (await pg.query(`SELECT is_factory_work, equipment_name FROM schedules WHERE id = $1`, [id1])).rows[0];
  assert(otherUntouched.is_factory_work === false && otherUntouched.equipment_name === "DAY1-EDIT", "factory update does not touch another schedule");

  let bothRejected = false;
  await pg.query(`DROP TRIGGER schedules_enforce_factory_work ON schedules`);
  try {
    await pg.query(`UPDATE schedules SET is_factory_work = TRUE, returned_at = NOW() WHERE id = $1`, [id2]);
  } catch (error) {
    bothRejected = String(error?.message || error).includes("schedules_factory_work_excludes_returned");
  }
  assert(bothRejected, "factory work and return cannot both be stored");
  await pg.query(`
    CREATE TRIGGER schedules_enforce_factory_work
    BEFORE INSERT OR UPDATE ON public.schedules
    FOR EACH ROW EXECUTE FUNCTION public.schedules_enforce_factory_work()
  `);

  const emergencies = await pg.query(`SELECT to_regclass('public.schedule_emergencies') AS t`);
  assert(emergencies.rows[0].t === null, "local fixture has no emergency table changes");

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nverify-040-041: PASSED");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
