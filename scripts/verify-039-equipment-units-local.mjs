/**
 * 039 最終版のローカル検証（本番書き込みなし）
 *   node scripts/verify-039-equipment-units-local.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
function pass(msg) {
  console.log("PASS:", msg);
}
function fail(msg) {
  failed += 1;
  console.error("FAIL:", msg);
}

function normalizeEquipmentUnits(units) {
  const cleaned = units
    .filter(Boolean)
    .slice(0, 20)
    .map((unit, index) => ({
      unit_index: index + 1,
      equipment_name: String(unit.equipment_name ?? "").trim(),
      inspection_type: String(unit.inspection_type ?? "").trim(),
      member_ids: Array.isArray(unit.member_ids)
        ? [...new Set(unit.member_ids.filter(Boolean))]
        : [],
    }));
  return cleaned.length
    ? cleaned
    : [{ unit_index: 1, equipment_name: "", inspection_type: "", member_ids: [] }];
}

function multiEquipmentLabel(n) {
  return n < 2 ? "" : `1日${n}台`;
}

function isConsecutive(units) {
  return units.every((u, i) => u.unit_index === i + 1);
}

{
  const u = normalizeEquipmentUnits([
    { unit_index: 9, equipment_name: "A" },
    { unit_index: 3, equipment_name: "B" },
    { unit_name: "C", equipment_name: "C" },
  ]);
  if (isConsecutive(u) && u.length === 3) pass("normalize forces consecutive 1..N");
  else fail("consecutive normalize");

  for (const n of [3, 4, 5]) {
    const units = normalizeEquipmentUnits(
      Array.from({ length: n }, (_, i) => ({ equipment_name: `E${i + 1}` }))
    );
    if (units.length === n && multiEquipmentLabel(n) === `1日${n}台` && isConsecutive(units)) {
      pass(`${n}台 label + consecutive`);
    } else fail(`${n}台`);
  }
}

{
  const root = process.cwd();
  const body = readFileSync(join(root, "supabase/migrations/039_schedule_equipment_units.sql"), "utf8");
  const post = readFileSync(join(root, "supabase/migrations/039_postcheck.sql"), "utf8");
  const rollback = readFileSync(join(root, "supabase/rollback/039_rollback.sql"), "utf8");
  const saveRoute = readFileSync(join(root, "src/app/api/bff/schedules/save/route.ts"), "utf8");
  const series = readFileSync(join(root, "src/lib/supabase/schedule-series.ts"), "utf8");

  const checks = [
    ["atomic replace RPC", /replace_schedule_equipment_units/],
    ["atomic save wrapper", /save_schedule_with_equipment_units/],
    ["validate before DELETE", /先に検証（失敗しても DELETE しない）/],
    ["consecutive check", /unit_index must be consecutive starting at 1/],
    ["visit-only guard", /equipment units are only allowed on visit schedules/],
    ["unknown member reject", /unknown member_id in equipment unit/],
    ["office/inactive new assign reject", /inactive or office staff cannot be newly assigned/],
    ["office names", /衣笠.*蔵元.*深澤.*塩田/s],
    ["prev members grandfather", /_zaiko_prev_unit_members/],
    ["legacy sync trigger", /sync_schedule_equipment_units_from_legacy/],
    ["skip trigger during replace", /zaiko\.replacing_equipment_units/],
    ["skip legacy before save_schedule", /v_skip_legacy := \(v_type IS DISTINCT FROM 'visit'\) OR \(p_equipment_units IS NOT NULL\)/],
    ["preserve unit>=3 on dual sync", /unit_index >= 3 は触らない/],
    ["reject legacy reduce 3+", /cannot reduce equipment units via legacy columns while 3 or more/],
    ["unit1 legacy sync in replace", /equipment_name = v_name1/],
    ["FOR UPDATE lock", /FOR UPDATE/],
    ["clear non-visit units", /訪問以外/],
  ];
  for (const [label, re] of checks) {
    if (re.test(body)) pass(`SQL: ${label}`);
    else fail(`SQL: ${label}`);
  }

  if (/unit1_inspection_mismatch/.test(post) && /unit2_members_mismatch/.test(post) && /non_consecutive_schedules/.test(post) && /non_visit_unit_rows/.test(post)) {
    pass("postcheck: name/inspection/members/consecutive/non-visit");
  } else fail("postcheck fields");

  if (/実行前に必ず/.test(rollback) && /3台目以降/.test(rollback) && /COPY \(/.test(rollback)) {
    pass("rollback warns backup required + COPY example");
  } else fail("rollback backup warning");

  if (/saveScheduleWithEquipmentUnits/.test(saveRoute) && /equipmentEmbedded/.test(saveRoute)) {
    pass("BFF uses atomic save_schedule_with_equipment_units");
  } else fail("BFF atomic save");

  if (/SERIES_PARTIAL/.test(saveRoute) && /登録済み:/.test(saveRoute) && /失敗した日付:/.test(saveRoute)) {
    pass("BFF multi-day partial failure reports saved/failed dates");
  } else fail("BFF multi-day partial messaging");

  if (/loadEquipmentUnitsByScheduleIds/.test(series) && /\.in\("schedule_id", scheduleIds\)/.test(series)) {
    pass("equipment units loaded in bulk by schedule ids");
  } else fail("bulk equipment fetch");

  if (/save_schedule_with_equipment_units/.test(series) && /replace_schedule_equipment_units/.test(series)) {
    pass("app client RPCs wired");
  } else fail("app client RPCs");

  if (!/\.delete\(\)\.in\("schedule_id"/.test(series)) {
    pass("no non-atomic delete+insert in app");
  } else fail("non-atomic delete still in app");
}

console.log(`\n=== Summary: ${failed === 0 ? "all passed" : failed + " failed"} ===`);
process.exit(failed === 0 ? 0 : 1);
