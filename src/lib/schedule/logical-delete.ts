import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveOperationActor } from "@/lib/operation-log/actor";
import { loadEquipmentUnitsByScheduleIds } from "@/lib/supabase/schedule-series";

export type CalendarDeleteKind =
  | "schedule"
  | "series"
  | "series_day"
  | "unit"
  | "held_work"
  | "emergency";

export type CalendarActorStamp = {
  deviceId: string | null;
  deviceName: string;
  operatorName: string | null;
  extensionNumber: string | null;
  deletedBy: string;
};

export async function calendarActorStamp(request: Request): Promise<CalendarActorStamp> {
  const actor = await resolveOperationActor(request);
  const deletedBy =
    actor.deviceId ||
    actor.actorUserId ||
    actor.operatorName ||
    actor.deviceName ||
    "unknown";
  return {
    deviceId: actor.deviceId,
    deviceName: actor.deviceName,
    operatorName: actor.operatorName,
    extensionNumber: actor.extensionNumber,
    deletedBy,
  };
}

function equipmentSummary(units: Array<Record<string, unknown>>): Array<Record<string, string>> {
  return units.map((unit) => ({
    equipment_name: String(unit.equipment_name ?? ""),
    machine_number: String(unit.machine_number ?? ""),
    facility_name: String(unit.facility_name ?? ""),
  }));
}

export async function snapshotScheduleBundle(
  supabase: SupabaseClient,
  scheduleId: string
): Promise<Record<string, unknown> | null> {
  const schedule = await supabase.from("schedules").select("*").eq("id", scheduleId).maybeSingle();
  if (schedule.error || !schedule.data) return null;
  const units = await loadEquipmentUnitsByScheduleIds(supabase, [scheduleId]);
  const assignments = await supabase
    .from("schedule_assignments")
    .select("member_id")
    .eq("schedule_id", scheduleId);
  return {
    schedule: schedule.data,
    equipment_units: units.bySchedule.get(scheduleId) ?? [],
    member_ids: ((assignments.data ?? []) as Array<{ member_id: string }>).map((row) => row.member_id),
  };
}

export async function recordCalendarDeletion(
  supabase: SupabaseClient,
  input: {
    kind: CalendarDeleteKind;
    targetId: string;
    relatedIds?: Record<string, unknown>;
    customerName?: string;
    workDate?: string | null;
    equipment?: Array<Record<string, unknown>>;
    snapshot: unknown;
    actor: CalendarActorStamp;
  }
): Promise<void> {
  const equipment = equipmentSummary(input.equipment ?? []);
  const searchText = [
    input.customerName ?? "",
    input.workDate ?? "",
    input.actor.deviceName,
    input.actor.operatorName ?? "",
    input.actor.extensionNumber ?? "",
    ...equipment.flatMap((item) => [item.equipment_name, item.machine_number, item.facility_name]),
  ]
    .filter(Boolean)
    .join(" ");
  const payload = {
    target_kind: input.kind,
    target_id: input.targetId,
    related_ids: input.relatedIds ?? {},
    customer_name: input.customerName ?? "",
    work_date: input.workDate || null,
    equipment_summary: equipment,
    search_text: searchText,
    snapshot: input.snapshot ?? {},
    device_id: input.actor.deviceId,
    device_name: input.actor.deviceName,
    operator_name: input.actor.operatorName,
    extension_number: input.actor.extensionNumber,
    deleted_by: input.actor.deletedBy,
  };
  let inserted = await supabase.from("calendar_deletions").insert(payload);
  if (inserted.error && /search_text/.test(inserted.error.message ?? "")) {
    const { search_text: _search, ...withoutSearch } = payload;
    void _search;
    inserted = await supabase.from("calendar_deletions").insert(withoutSearch);
  }
  if (inserted.error && !/calendar_deletions|does not exist|Could not find/.test(inserted.error.message ?? "")) {
    throw new Error(inserted.error.message);
  }
}

export async function hideSchedules(
  supabase: SupabaseClient,
  ids: string[],
  deletedBy: string
): Promise<void> {
  if (ids.length === 0) return;
  const rpc = await supabase.rpc("logical_delete_schedules", {
    p_ids: ids,
    p_deleted_by: deletedBy,
  });
  if (!rpc.error) return;
  if (!/logical_delete_schedules|Could not find|does not exist/.test(rpc.error.message ?? "")) {
    throw new Error(rpc.error.message);
  }
  const updated = await supabase
    .from("schedules")
    .update({ deleted_at: new Date().toISOString(), deleted_by: deletedBy })
    .in("id", ids)
    .is("deleted_at", null);
  if (updated.error) throw new Error(updated.error.message);
}

export async function hideHeldWork(
  supabase: SupabaseClient,
  id: string,
  deletedBy: string
): Promise<void> {
  const updated = await supabase
    .from("held_works")
    .update({ deleted_at: new Date().toISOString(), deleted_by: deletedBy })
    .eq("id", id)
    .is("deleted_at", null);
  if (updated.error) throw new Error(updated.error.message);
}

export async function recordRemovedUnits(
  supabase: SupabaseClient,
  scheduleId: string,
  beforeUnits: Array<Record<string, unknown>>,
  afterKeys: Set<string>,
  actor: CalendarActorStamp,
  customerName: string,
  workDate: string
): Promise<void> {
  for (const unit of beforeUnits) {
    const key = String(unit.machine_key ?? "");
    if (!key || afterKeys.has(key)) continue;
    const current = await supabase
      .from("schedule_equipment_units")
      .select("id,deleted_at")
      .eq("schedule_id", scheduleId)
      .eq("machine_key", key)
      .not("deleted_at", "is", null)
      .order("deleted_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (current.error) {
      throw new Error(current.error.message);
    }
    const unitId = (current.data as { id?: string } | null)?.id;
    if (!unitId) continue;
    await recordCalendarDeletion(supabase, {
      kind: "unit",
      targetId: unitId,
      relatedIds: { schedule_id: scheduleId, machine_key: key },
      customerName,
      workDate,
      equipment: [unit],
      snapshot: { schedule_id: scheduleId, unit },
      actor,
    });
  }
}

export async function recordRemovedUnitsAfterSave(
  supabase: SupabaseClient,
  scheduleIds: string[],
  beforeBySchedule: Map<string, Array<Record<string, unknown>>>,
  actor: CalendarActorStamp
): Promise<void> {
  for (const scheduleId of scheduleIds) {
    const beforeUnits = beforeBySchedule.get(scheduleId) ?? [];
    if (beforeUnits.length === 0) continue;
    const afterLoad = await loadEquipmentUnitsByScheduleIds(supabase, [scheduleId]);
    const afterKeys = new Set(
      (afterLoad.bySchedule.get(scheduleId) ?? [])
        .map((unit) => unit.machine_key)
        .filter((key): key is string => Boolean(key))
    );
    const schedule = await supabase
      .from("schedules")
      .select("customer_name,schedule_date")
      .eq("id", scheduleId)
      .maybeSingle();
    await recordRemovedUnits(
      supabase,
      scheduleId,
      beforeUnits,
      afterKeys,
      actor,
      String((schedule.data as { customer_name?: string } | null)?.customer_name ?? ""),
      String((schedule.data as { schedule_date?: string } | null)?.schedule_date ?? "")
    );
  }
}
