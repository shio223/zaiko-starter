import type { SupabaseClient } from "@supabase/supabase-js";
import { isPastScheduleDate, PAST_SCHEDULE_DELETE_MESSAGE } from "@/lib/schedule/past-delete";
import { isHiddenCalendarDerivedRecord } from "@/lib/service-records/windows";
import {
  loadEquipmentUnitsByScheduleIds,
  writeEquipmentUnits,
  type EquipmentUnitWrite,
} from "@/lib/supabase/schedule-series";

export type ServiceRecordDeleteMode = "record" | "record_and_calendar";

export type ServiceRecordDeletePreview = {
  recordId: string;
  workDate: string;
  companyName: string;
  equipmentName: string;
  machineNumber: string;
  sourceKind: string;
  canDeleteCalendar: boolean;
  calendarBlockReason: string;
  calendarDate: string;
  calendarCustomer: string;
  calendarMachines: string[];
  otherMachineCount: number;
  otherSeriesDayCount: number;
  recordCount: number;
  calendarCount: number;
};

type RecordRow = {
  id: string;
  source_kind?: string;
  schedule_id?: string | null;
  machine_key?: string | null;
  emergency_id?: string | null;
  work_date?: string | null;
  work_date_text?: string;
  company_name?: string;
  customer_name?: string;
  site_name?: string;
  equipment_name?: string;
  machine_number?: string;
  unit_index?: number;
  record_status: string;
};

function companyOf(row: RecordRow): string {
  return (row.company_name || row.site_name || row.customer_name || "").trim();
}

function dateOf(row: RecordRow): string {
  return (row.work_date || row.work_date_text || "").trim();
}

async function loadRecord(supabase: SupabaseClient, id: string): Promise<RecordRow | null> {
  const current = await supabase
    .from("service_records")
    .select(
      "id,source_kind,schedule_id,machine_key,emergency_id,work_date,work_date_text,company_name,customer_name,site_name,equipment_name,machine_number,unit_index,record_status"
    )
    .eq("id", id)
    .maybeSingle();
  if (current.error) throw new Error(current.error.message);
  return (current.data as RecordRow | null) ?? null;
}

async function loadSchedule(
  supabase: SupabaseClient,
  scheduleId: string
): Promise<{
  id: string;
  schedule_date: string;
  customer_name: string;
  site_name: string;
  series_id: string | null;
  deleted_at: string | null;
} | null> {
  let current = await supabase
    .from("schedules")
    .select("id,schedule_date,customer_name,site_name,series_id,deleted_at")
    .eq("id", scheduleId)
    .maybeSingle();
  if (current.error && /deleted_at/.test(current.error.message ?? "")) {
    current = await supabase
      .from("schedules")
      .select("id,schedule_date,customer_name,site_name,series_id")
      .eq("id", scheduleId)
      .maybeSingle();
  }
  if (current.error) throw new Error(current.error.message);
  if (!current.data) return null;
  const row = current.data as {
    id: string;
    schedule_date: string;
    customer_name: string;
    site_name: string;
    series_id?: string | null;
    deleted_at?: string | null;
  };
  return {
    id: row.id,
    schedule_date: row.schedule_date,
    customer_name: row.customer_name ?? "",
    site_name: row.site_name ?? "",
    series_id: row.series_id ?? null,
    deleted_at: row.deleted_at ?? null,
  };
}

async function seriesDayCount(
  supabase: SupabaseClient,
  seriesId: string | null,
  scheduleId: string
): Promise<number> {
  if (!seriesId) return 0;
  const siblings = await supabase
    .from("schedules")
    .select("id,deleted_at")
    .eq("series_id", seriesId);
  if (siblings.error && /deleted_at/.test(siblings.error.message ?? "")) {
    const fallback = await supabase.from("schedules").select("id").eq("series_id", seriesId);
    if (fallback.error) throw new Error(fallback.error.message);
    return ((fallback.data ?? []) as Array<{ id: string }>).filter((row) => row.id !== scheduleId).length;
  }
  if (siblings.error) throw new Error(siblings.error.message);
  return ((siblings.data ?? []) as Array<{ id: string; deleted_at?: string | null }>).filter(
    (row) => row.id !== scheduleId && !row.deleted_at
  ).length;
}

export async function previewServiceRecordDelete(
  supabase: SupabaseClient,
  id: string
): Promise<ServiceRecordDeletePreview> {
  const row = await loadRecord(supabase, id);
  if (!row) throw new Error("実績が見つかりません。");
  if (row.record_status === "hidden") throw new Error("この実績は表示できません。");
  if (isHiddenCalendarDerivedRecord(row)) throw new Error("この実績は表示できません。");

  const preview: ServiceRecordDeletePreview = {
    recordId: row.id,
    workDate: dateOf(row),
    companyName: companyOf(row),
    equipmentName: (row.equipment_name ?? "").trim(),
    machineNumber: (row.machine_number ?? "").trim(),
    sourceKind: row.source_kind ?? "",
    canDeleteCalendar: false,
    calendarBlockReason: "カレンダーに紐づかない実績のため、実績のみ削除できます。",
    calendarDate: "",
    calendarCustomer: "",
    calendarMachines: [],
    otherMachineCount: 0,
    otherSeriesDayCount: 0,
    recordCount: 1,
    calendarCount: 0,
  };

  if (row.source_kind === "emergency" && row.emergency_id) {
    const emergency = await supabase
      .from("schedule_emergencies")
      .select("id,customer_name,site_name,equipment_name,status,received_at,started_at,created_at")
      .eq("id", row.emergency_id)
      .maybeSingle();
    if (emergency.error) throw new Error(emergency.error.message);
    if (!emergency.data || (emergency.data as { status?: string }).status === "cancelled") {
      preview.calendarBlockReason = "紐づく突発予定が見つからないため、実績のみ削除できます。";
      return preview;
    }
    const item = emergency.data as {
      customer_name?: string;
      site_name?: string;
      equipment_name?: string;
      received_at?: string | null;
      started_at?: string | null;
      created_at?: string;
    };
    const stamp = item.started_at || item.received_at || item.created_at || "";
    const workDate = stamp
      ? new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Tokyo",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(stamp))
      : dateOf(row);
    preview.calendarDate = workDate;
    preview.calendarCustomer = (item.site_name || item.customer_name || "").trim();
    preview.calendarMachines = [(item.equipment_name ?? "").trim()].filter(Boolean);
    if (isPastScheduleDate(workDate)) {
      preview.calendarBlockReason = PAST_SCHEDULE_DELETE_MESSAGE;
      return preview;
    }
    preview.canDeleteCalendar = true;
    preview.calendarBlockReason = "";
    preview.calendarCount = 1;
    return preview;
  }

  if (row.source_kind !== "visit" || !row.schedule_id) {
    return preview;
  }

  const schedule = await loadSchedule(supabase, row.schedule_id);
  if (!schedule || schedule.deleted_at) {
    preview.calendarBlockReason = "紐づくカレンダー予定が見つからないため、実績のみ削除できます。";
    return preview;
  }

  const units = await loadEquipmentUnitsByScheduleIds(supabase, [schedule.id]);
  const unitRows = units.status === "ok" ? units.bySchedule.get(schedule.id) ?? [] : [];
  const machines = unitRows
    .map((unit) => {
      const name = (unit.equipment_name ?? "").trim();
      const number = (unit.machine_number ?? "").trim();
      return number ? `${name} ${number}`.trim() : name;
    })
    .filter(Boolean);
  preview.calendarDate = schedule.schedule_date;
  preview.calendarCustomer = (schedule.site_name || schedule.customer_name || "").trim();
  preview.calendarMachines = machines.length > 0 ? machines : [preview.equipmentName].filter(Boolean);
  preview.otherMachineCount = Math.max(0, unitRows.length - 1);
  preview.otherSeriesDayCount = await seriesDayCount(supabase, schedule.series_id, schedule.id);

  if (isPastScheduleDate(schedule.schedule_date)) {
    preview.calendarBlockReason = PAST_SCHEDULE_DELETE_MESSAGE;
    return preview;
  }

  preview.canDeleteCalendar = true;
  preview.calendarBlockReason = "";
  preview.calendarCount = 1;
  return preview;
}

async function hideRecord(
  supabase: SupabaseClient,
  row: RecordRow,
  mode: ServiceRecordDeleteMode,
  deletedBy: string,
  calendarSnapshot: Record<string, unknown> | null,
  calendarAction: string
): Promise<void> {
  const deletedAt = new Date().toISOString();
  const snapshot = { ...row };
  const updated = await supabase
    .from("service_records")
    .update({
      record_status: "hidden",
      deleted_at: deletedAt,
      deleted_by: deletedBy,
      deleted_mode: mode,
      deleted_snapshot: snapshot,
    })
    .eq("id", row.id)
    .neq("record_status", "hidden");
  if (updated.error && /deleted_at|deleted_by|deleted_mode|deleted_snapshot/.test(updated.error.message ?? "")) {
    const fallback = await supabase
      .from("service_records")
      .update({ record_status: "hidden" })
      .eq("id", row.id)
      .neq("record_status", "hidden");
    if (fallback.error) throw new Error(fallback.error.message);
  } else if (updated.error) {
    throw new Error(updated.error.message);
  }

  const hidden = await supabase
    .from("service_records")
    .select("record_status")
    .eq("id", row.id)
    .maybeSingle();
  if ((hidden.data as { record_status?: string } | null)?.record_status !== "hidden") {
    throw new Error("削除できませんでした。");
  }

  const logged = await supabase.from("service_record_deletions").insert({
    record_id: row.id,
    schedule_id: row.schedule_id ?? null,
    machine_key: row.machine_key ?? null,
    emergency_id: row.emergency_id ?? null,
    source_kind: row.source_kind ?? "",
    delete_mode: mode,
    deleted_at: deletedAt,
    deleted_by: deletedBy,
    record_snapshot: snapshot,
    calendar_snapshot: calendarSnapshot,
    calendar_action: calendarAction,
  });
  if (logged.error && !/service_record_deletions|Could not find|does not exist/.test(logged.error.message ?? "")) {
    throw new Error(logged.error.message);
  }
}

async function hideSchedule(
  supabase: SupabaseClient,
  scheduleId: string,
  deletedBy: string
): Promise<void> {
  const updated = await supabase
    .from("schedules")
    .update({ deleted_at: new Date().toISOString(), deleted_by: deletedBy })
    .eq("id", scheduleId)
    .is("deleted_at", null);
  if (updated.error) throw new Error(updated.error.message);
}

function findTargetUnit(
  units: EquipmentUnitWrite[],
  row: RecordRow
): EquipmentUnitWrite | null {
  if (row.machine_key) {
    const byKey = units.find((unit) => unit.machine_key === row.machine_key);
    if (byKey) return byKey;
  }
  if (row.unit_index) {
    const byIndex = units.find((unit) => unit.unit_index === row.unit_index);
    if (byIndex) return byIndex;
  }
  const name = (row.equipment_name ?? "").trim();
  const number = (row.machine_number ?? "").trim();
  const byName = units.filter((unit) => {
    if ((unit.equipment_name ?? "").trim() !== name) return false;
    if (!number) return true;
    return (unit.machine_number ?? "").trim() === number;
  });
  return byName.length === 1 ? byName[0] : null;
}

async function removeMachineFromSchedule(
  supabase: SupabaseClient,
  scheduleId: string,
  row: RecordRow
): Promise<"removed" | "last" | "missing"> {
  const loaded = await loadEquipmentUnitsByScheduleIds(supabase, [scheduleId]);
  if (loaded.status !== "ok") return "missing";
  const units = loaded.bySchedule.get(scheduleId) ?? [];
  if (units.length <= 1) return "last";
  const target = findTargetUnit(units, row);
  if (!target) return "missing";
  const remain = units.filter((unit) => unit !== target);
  if (remain.length === 0) return "last";
  const rewritten: EquipmentUnitWrite[] = remain.map((unit, index) => ({
    ...unit,
    unit_index: index + 1,
  }));
  const written = await writeEquipmentUnits(supabase, [scheduleId], rewritten);
  if (written !== "ok") throw new Error("機械情報を更新できませんでした。");
  return "removed";
}

async function applyAtomicDelete(
  supabase: SupabaseClient,
  input: {
    recordId: string;
    mode: ServiceRecordDeleteMode;
    deletedBy: string;
    calendarAction: string;
    calendarSnapshot: Record<string, unknown> | null;
    scheduleId: string | null;
    remainingUnits: EquipmentUnitWrite[] | null;
  }
): Promise<"ok" | "missing"> {
  const remaining = input.remainingUnits
    ? input.remainingUnits.map((unit, index) => ({
        unit_index: index + 1,
        equipment_name: unit.equipment_name,
        machine_number: unit.machine_number ?? "",
        facility_name: unit.facility_name ?? "",
        inspection_type: unit.inspection_type,
        member_ids: unit.member_ids,
        schedule_changed: Boolean(unit.schedule_changed),
        schedule_changed_reason: unit.schedule_changed ? String(unit.schedule_changed_reason ?? "") : "",
        ...(unit.machine_key ? { machine_key: unit.machine_key } : {}),
      }))
    : null;
  const result = await supabase.rpc("apply_service_record_delete", {
    p_record_id: input.recordId,
    p_mode: input.mode,
    p_deleted_by: input.deletedBy,
    p_calendar_action: input.calendarAction,
    p_calendar_snapshot: input.calendarSnapshot,
    p_schedule_id: input.scheduleId,
    p_remaining_units: remaining,
  });
  if (!result.error) return "ok";
  const message = result.error.message ?? "";
  if (
    result.error.code === "PGRST202" ||
    result.error.code === "42883" ||
    message.includes("apply_service_record_delete") ||
    message.includes("Could not find the function")
  ) {
    return "missing";
  }
  throw new Error(message || "削除できませんでした。");
}

export async function deleteServiceRecord(
  supabase: SupabaseClient,
  id: string,
  mode: ServiceRecordDeleteMode,
  deletedBy: string
): Promise<void> {
  const preview = await previewServiceRecordDelete(supabase, id);
  const row = await loadRecord(supabase, id);
  if (!row) throw new Error("実績が見つかりません。");
  if (row.record_status === "hidden") return;

  if (mode === "record") {
    const atomic = await applyAtomicDelete(supabase, {
      recordId: row.id,
      mode: "record",
      deletedBy,
      calendarAction: "",
      calendarSnapshot: null,
      scheduleId: row.schedule_id ?? null,
      remainingUnits: null,
    });
    if (atomic === "ok") return;
    await hideRecord(supabase, row, "record", deletedBy, null, "");
    return;
  }

  if (!preview.canDeleteCalendar) {
    throw new Error(preview.calendarBlockReason || "カレンダーの予定は削除できません。");
  }

  if (row.source_kind === "emergency" && row.emergency_id) {
    const emergency = await supabase
      .from("schedule_emergencies")
      .select("*")
      .eq("id", row.emergency_id)
      .maybeSingle();
    if (emergency.error) throw new Error(emergency.error.message);
    const snapshot = (emergency.data as Record<string, unknown> | null) ?? null;
    const atomic = await applyAtomicDelete(supabase, {
      recordId: row.id,
      mode: "record_and_calendar",
      deletedBy,
      calendarAction: "cancel_emergency",
      calendarSnapshot: snapshot,
      scheduleId: row.schedule_id ?? null,
      remainingUnits: null,
    });
    if (atomic === "ok") return;
    const cancelled = await supabase.rpc("cancel_schedule_emergency", { p_id: row.emergency_id });
    if (cancelled.error) throw new Error(cancelled.error.message);
    await hideRecord(supabase, row, "record_and_calendar", deletedBy, snapshot, "cancel_emergency");
    return;
  }

  if (!row.schedule_id) {
    throw new Error("カレンダーに紐づかない実績のため、実績のみ削除できます。");
  }
  const schedule = await loadSchedule(supabase, row.schedule_id);
  if (!schedule || schedule.deleted_at) {
    throw new Error("紐づくカレンダー予定が見つかりません。");
  }
  if (isPastScheduleDate(schedule.schedule_date)) {
    throw new Error(PAST_SCHEDULE_DELETE_MESSAGE);
  }

  const units = await loadEquipmentUnitsByScheduleIds(supabase, [schedule.id]);
  const unitRows = units.status === "ok" ? units.bySchedule.get(schedule.id) ?? [] : [];
  const calendarSnapshot = {
    schedule,
    units: unitRows,
  };

  if (unitRows.length > 1) {
    const target = findTargetUnit(unitRows, row);
    if (!target) {
      throw new Error("同じ予定の他の機械を残すため、対象の機械を特定できませんでした。");
    }
    const remain = unitRows.filter((unit) => unit !== target);
    if (remain.length > 0) {
      const atomic = await applyAtomicDelete(supabase, {
        recordId: row.id,
        mode: "record_and_calendar",
        deletedBy,
        calendarAction: "remove_machine",
        calendarSnapshot,
        scheduleId: schedule.id,
        remainingUnits: remain,
      });
      if (atomic === "ok") return;
      const removed = await removeMachineFromSchedule(supabase, schedule.id, row);
      if (removed !== "removed") {
        throw new Error("同じ予定の他の機械を残すため、対象の機械を特定できませんでした。");
      }
      try {
        await hideRecord(supabase, row, "record_and_calendar", deletedBy, calendarSnapshot, "remove_machine");
      } catch (error) {
        await writeEquipmentUnits(supabase, [schedule.id], unitRows);
        throw error;
      }
      return;
    }
  }

  const atomic = await applyAtomicDelete(supabase, {
    recordId: row.id,
    mode: "record_and_calendar",
    deletedBy,
    calendarAction: "hide_schedule",
    calendarSnapshot,
    scheduleId: schedule.id,
    remainingUnits: null,
  });
  if (atomic === "ok") return;

  await hideSchedule(supabase, schedule.id, deletedBy);
  try {
    await hideRecord(supabase, row, "record_and_calendar", deletedBy, calendarSnapshot, "hide_schedule");
  } catch (error) {
    await supabase
      .from("schedules")
      .update({ deleted_at: null, deleted_by: "" })
      .eq("id", schedule.id);
    throw error;
  }
}
