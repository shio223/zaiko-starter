/**
 * 054 のローカル検証（本番書き込みなし）
 *   node scripts/verify-054-service-records-local.mjs
 */
import { readFileSync } from "node:fs";

let failed = 0;
function pass(msg) {
  console.log("PASS:", msg);
}
function fail(msg) {
  failed += 1;
  console.error("FAIL:", msg);
}

function readMachineKey(value) {
  if (typeof value !== "string") return undefined;
  const key = value.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key) ? key : undefined;
}

function normalizeEquipmentUnits(units) {
  return units.filter(Boolean).map((unit, index) => {
    const machineKey = readMachineKey(unit.machine_key);
    return {
      unit_index: index + 1,
      equipment_name: String(unit.equipment_name ?? "").trim(),
      inspection_type: String(unit.inspection_type ?? "").trim(),
      member_ids: Array.isArray(unit.member_ids) ? unit.member_ids : [],
      ...(machineKey ? { machine_key: machineKey } : {}),
    };
  });
}

function equipmentUnitsForSeriesDay(input) {
  if (input.sameDate && !input.anchor && input.existingUnits.length > 0) {
    return input.existingUnits.map((unit) => ({ ...unit, member_ids: [...unit.member_ids] }));
  }
  return input.submitted.map((unit) => ({
    unit_index: unit.unit_index,
    equipment_name: unit.equipment_name,
    inspection_type: unit.inspection_type,
    member_ids: !input.sameDate && input.visit ? [] : [...unit.member_ids],
    ...(input.sameDate && input.anchor && unit.machine_key ? { machine_key: unit.machine_key } : {}),
  }));
}

function groupServiceRecords(rows) {
  const groups = [];
  const indexByKey = new Map();
  const sorted = [...rows].sort((a, b) => {
    if (a.work_date !== b.work_date) return a.work_date < b.work_date ? -1 : 1;
    const aSched = a.schedule_id ?? a.id;
    const bSched = b.schedule_id ?? b.id;
    if (aSched !== bSched) return aSched < bSched ? -1 : 1;
    return a.unit_index - b.unit_index;
  });
  for (const row of sorted) {
    const key = row.source_kind === "visit" && row.schedule_id ? `visit:${row.schedule_id}:${row.work_date}` : `row:${row.id}`;
    const existing = indexByKey.get(key);
    if (existing === undefined) {
      indexByKey.set(key, groups.length);
      groups.push({ key, rows: [row] });
    } else {
      groups[existing].rows.push(row);
    }
  }
  return groups;
}

const keyA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const keyB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const reordered = normalizeEquipmentUnits([
  { equipment_name: "B", machine_key: keyB },
  { equipment_name: "A", machine_key: keyA },
]);
if (reordered[0].machine_key === keyB && reordered[1].machine_key === keyA && reordered[0].unit_index === 1) {
  pass("reorder keeps machine_key with the machine");
} else fail("reorder lost machine_key");

const copied = normalizeEquipmentUnits([{ equipment_name: "A" }]);
if (!copied[0].machine_key) pass("copy payload does not carry machine_key");
else fail("copy payload carried machine_key");

const sibling = equipmentUnitsForSeriesDay({
  visit: true,
  sameDate: true,
  anchor: false,
  submitted: [{ unit_index: 1, equipment_name: "A", inspection_type: "", member_ids: [], machine_key: keyA }],
  existingUnits: [{ unit_index: 1, equipment_name: "B", inspection_type: "", member_ids: [], machine_key: keyB }],
});
if (sibling[0].machine_key === keyB) pass("series sibling keeps its own machine_key");
else fail("series sibling lost its own machine_key");

const newDay = equipmentUnitsForSeriesDay({
  visit: true,
  sameDate: false,
  anchor: false,
  submitted: [{ unit_index: 1, equipment_name: "A", inspection_type: "", member_ids: ["m1"], machine_key: keyA }],
  existingUnits: [],
});
if (!newDay[0].machine_key && newDay[0].member_ids.length === 0) pass("new series day does not inherit machine_key");
else fail("new series day inherited machine_key");

const groups = groupServiceRecords([
  { id: "2", source_kind: "visit", schedule_id: "s1", work_date: "2026-12-02", unit_index: 2 },
  { id: "1", source_kind: "visit", schedule_id: "s1", work_date: "2026-12-02", unit_index: 1 },
  { id: "3", source_kind: "visit", schedule_id: "s2", work_date: "2026-12-02", unit_index: 1 },
  { id: "4", source_kind: "emergency", schedule_id: "s1", work_date: "2026-12-02", unit_index: 1 },
]);
if (groups.length === 3 && groups[0].rows.length === 2) pass("same schedule machines regroup for rowspan");
else fail("grouping failed");

const sql = readFileSync(new URL("../supabase/migrations/054_service_records.sql", import.meta.url), "utf8");
if (sql.includes("machine_key") && sql.includes("service_record_sync_jobs") && !sql.includes("039_schedule_equipment_units.sql を")) {
  pass("054 is additive and includes machine_key plus sync jobs");
} else fail("054 contents unexpected");

if (failed) {
  console.error(`failed=${failed}`);
  process.exit(1);
}
console.log("all passed");
