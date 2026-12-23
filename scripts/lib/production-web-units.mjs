import { OVERLAP_FROM, OVERLAP_TO } from "./excel-service-records-parse.mjs";
import { companyNameOf, tokyoDate } from "./overlap-match.mjs";
import { fetchAllRows } from "./zaiko-production-guard.mjs";

export async function loadVisitUnits(supabase, fromDate, toDate, { requireMachineKey }) {
  const visitRows = await fetchAllRows(() =>
    supabase
      .from("schedules")
      .select("id,schedule_date,site_name,customer_name")
      .eq("entry_type", "visit")
      .gte("schedule_date", fromDate)
      .lte("schedule_date", toDate)
      .order("schedule_date", { ascending: true })
      .order("id", { ascending: true })
  );
  const ids = visitRows.map((row) => row.id);
  const unitSelect = requireMachineKey
    ? "schedule_id,machine_key,unit_index,equipment_name,inspection_type,member_ids"
    : "schedule_id,unit_index,equipment_name,inspection_type,member_ids";
  const unitRows = ids.length
    ? await fetchAllRows(() =>
        supabase
          .from("schedule_equipment_units")
          .select(unitSelect)
          .in("schedule_id", ids)
          .order("schedule_id", { ascending: true })
          .order("unit_index", { ascending: true })
      )
    : [];
  const assignmentRows = ids.length
    ? await fetchAllRows(() =>
        supabase
          .from("schedule_assignments")
          .select("schedule_id,member_id")
          .in("schedule_id", ids)
          .order("schedule_id", { ascending: true })
      )
    : [];
  const memberIds = [
    ...new Set(
      [
        ...assignmentRows.map((row) => row.member_id),
        ...unitRows.flatMap((unit) => (Array.isArray(unit.member_ids) ? unit.member_ids : [])),
      ].filter(Boolean)
    ),
  ];
  const members = memberIds.length
    ? await supabase.from("schedule_members").select("id,name").in("id", memberIds)
    : { data: [], error: null };
  if (members.error) throw new Error(members.error.message);
  const memberName = new Map((members.data ?? []).map((row) => [row.id, row.name]));
  const commonBySchedule = new Map();
  for (const row of assignmentRows) {
    const list = commonBySchedule.get(row.schedule_id) ?? [];
    list.push(row.member_id);
    commonBySchedule.set(row.schedule_id, list);
  }
  const namesOf = (idsForUnit) =>
    idsForUnit.map((id) => memberName.get(id) ?? "").filter(Boolean).join("、");
  const bySchedule = new Map(visitRows.map((row) => [row.id, row]));
  return unitRows.flatMap((unit) => {
    const schedule = bySchedule.get(unit.schedule_id);
    if (!schedule) return [];
    if (requireMachineKey && !unit.machine_key) {
      throw new Error("machine_key が無い機器行があります。054 適用後に再実行してください。");
    }
    const unitMembers = Array.isArray(unit.member_ids) ? unit.member_ids.filter(Boolean) : [];
    return [
      {
        id: schedule.id,
        kind: "visit",
        machine_key: unit.machine_key ?? null,
        unit_index: unit.unit_index ?? 1,
        work_date: schedule.schedule_date,
        site_name: schedule.site_name ?? "",
        customer_name: schedule.customer_name ?? "",
        company_name: companyNameOf(schedule.site_name, schedule.customer_name),
        equipment_name: unit.equipment_name ?? "",
        inspection_type: unit.inspection_type ?? "",
        workers: namesOf(unitMembers.length > 0 ? unitMembers : commonBySchedule.get(schedule.id) ?? []),
      },
    ];
  });
}

export async function loadEmergencyUnits(supabase, fromDate, toDate) {
  const emergencyRows = await fetchAllRows(() =>
    supabase
      .from("schedule_emergencies")
      .select(
        "id,schedule_id,site_name,customer_name,equipment_name,inspection_type,started_at,received_at,created_at,status"
      )
      .order("id", { ascending: true })
  );
  const rows = emergencyRows.filter((row) => row.status !== "cancelled");
  const ids = rows.map((row) => row.id);
  const assignments = ids.length
    ? await supabase.from("schedule_emergency_assignments").select("emergency_id,member_id").in("emergency_id", ids)
    : { data: [], error: null };
  if (assignments.error) throw new Error(assignments.error.message);
  const memberIds = [...new Set((assignments.data ?? []).map((row) => row.member_id).filter(Boolean))];
  const members = memberIds.length
    ? await supabase.from("schedule_members").select("id,name").in("id", memberIds)
    : { data: [], error: null };
  if (members.error) throw new Error(members.error.message);
  const memberName = new Map((members.data ?? []).map((row) => [row.id, row.name]));
  const membersByEmergency = new Map();
  for (const row of assignments.data ?? []) {
    const list = membersByEmergency.get(row.emergency_id) ?? [];
    list.push(row.member_id);
    membersByEmergency.set(row.emergency_id, list);
  }
  return rows
    .map((row) => {
      const stamp = row.started_at || row.received_at || row.created_at;
      const workDate = tokyoDate(stamp);
      const idsFor = membersByEmergency.get(row.id) ?? [];
      return {
        id: row.id,
        kind: "emergency",
        machine_key: null,
        schedule_id: row.schedule_id ?? null,
        work_date: workDate,
        site_name: row.site_name ?? "",
        customer_name: row.customer_name ?? "",
        company_name: companyNameOf(row.site_name, row.customer_name),
        equipment_name: row.equipment_name ?? "",
        inspection_type: row.inspection_type ?? "",
        workers: idsFor.map((id) => memberName.get(id) ?? "").filter(Boolean).join("、"),
      };
    })
    .filter((row) => row.work_date >= fromDate && row.work_date <= toDate);
}

export async function loadOverlapWebUnits(supabase, requireMachineKey) {
  const visits = await loadVisitUnits(supabase, OVERLAP_FROM, OVERLAP_TO, { requireMachineKey });
  const emergencies = await loadEmergencyUnits(supabase, OVERLAP_FROM, OVERLAP_TO);
  return [...visits, ...emergencies];
}
