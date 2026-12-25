import type { SupabaseClient } from "@supabase/supabase-js";

export const SERIES_MISSING_MESSAGE =
  "複数日予定と仮予定を保存するには、supabase/migrations/030_schedule_series_and_tentative.sql の適用が必要です。";

const MAX_SERIES_DAYS = 31;

export function addDateKey(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function datesBetween(start: string, end: string): string[] | null {
  if (end < start) return null;
  const dates: string[] = [];
  let current = start;
  while (current <= end) {
    dates.push(current);
    if (dates.length > MAX_SERIES_DAYS) return null;
    current = addDateKey(current, 1);
  }
  return dates;
}

export function isMissingSeriesColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("is_tentative") ||
    message.includes("series_id") ||
    message.includes("series_start")
  );
}

export async function seriesColumnsReady(supabase: SupabaseClient): Promise<boolean> {
  const { error } = await supabase.from("schedules").select("is_tentative,series_id").limit(1);
  if (!error) return true;
  if (isMissingSeriesColumn(error)) return false;
  throw new Error(error.message);
}

type SeriesRow = {
  id: string;
  schedule_date: string;
  series_id: string | null;
};

export async function loadSeriesRows(
  supabase: SupabaseClient,
  id: string
): Promise<SeriesRow[]> {
  let current = await supabase
    .from("schedules")
    .select("id,schedule_date,series_id,deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (current.error && /deleted_at/.test(current.error.message ?? "")) {
    current = await supabase
      .from("schedules")
      .select("id,schedule_date,series_id")
      .eq("id", id)
      .maybeSingle();
  }
  if (current.error) throw new Error(current.error.message);
  if (!current.data) return [];
  const row = current.data as SeriesRow & { deleted_at?: string | null };
  if (row.deleted_at) return [];
  if (!row.series_id) return [row];
  const siblings = await supabase
    .from("schedules")
    .select("id,schedule_date,series_id,deleted_at")
    .eq("series_id", row.series_id)
    .is("deleted_at", null);
  if (siblings.error && /deleted_at/.test(siblings.error.message ?? "")) {
    const fallback = await supabase
      .from("schedules")
      .select("id,schedule_date,series_id")
      .eq("series_id", row.series_id);
    if (fallback.error) throw new Error(fallback.error.message);
    return (fallback.data ?? []) as SeriesRow[];
  }
  if (siblings.error) throw new Error(siblings.error.message);
  return ((siblings.data ?? []) as Array<SeriesRow & { deleted_at?: string | null }>).filter(
    (item) => !item.deleted_at
  );
}

/** 予定ごとの共通担当。連続日程の他の日へはコピーしない。 */
export async function loadAssignmentMemberIds(
  supabase: SupabaseClient,
  scheduleIds: string[]
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (scheduleIds.length === 0) return map;
  const { data, error } = await supabase
    .from("schedule_assignments")
    .select("schedule_id,member_id")
    .in("schedule_id", scheduleIds);
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    const item = row as { schedule_id: string; member_id: string };
    const list = map.get(item.schedule_id) ?? [];
    list.push(item.member_id);
    map.set(item.schedule_id, list);
  }
  return map;
}

export async function writeSeriesMeta(
  supabase: SupabaseClient,
  idsByDate: { id: string; date: string }[],
  start: string,
  end: string,
  tentative: boolean,
  existingSeriesId?: string | null
): Promise<void> {
  const multi = idsByDate.length > 1;
  const seriesId = multi ? existingSeriesId || crypto.randomUUID() : null;
  for (let index = 0; index < idsByDate.length; index++) {
    const item = idsByDate[index];
    const { error } = await supabase
      .from("schedules")
      .update({
        is_tentative: tentative,
        series_id: seriesId,
        series_start: multi ? start : null,
        series_end: multi ? end : null,
        series_index: multi ? index + 1 : null,
        series_length: multi ? idsByDate.length : null,
      })
      .eq("id", item.id);
    if (error) throw new Error(error.message);
  }
}

export function isMissingMarkColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("is_remaining") ||
    message.includes("sales_completed")
  );
}

/** 残だけを書く。売上完は通常保存では変えない。列が無いとき false は無視する。 */
export async function writeRemaining(
  supabase: SupabaseClient,
  ids: string[],
  remaining: boolean
): Promise<"ok" | "missing"> {
  if (ids.length === 0) return "ok";
  const { error } = await supabase.from("schedules").update({ is_remaining: remaining }).in("id", ids);
  if (!error) return "ok";
  if (isMissingMarkColumn(error)) return "missing";
  throw new Error(error.message);
}

export async function writeCaseOwner(
  supabase: SupabaseClient,
  ids: string[],
  caseOwner: string | null
): Promise<"ok" | "missing"> {
  if (ids.length === 0) return "ok";
  const { error } = await supabase.from("schedules").update({ case_owner: caseOwner }).in("id", ids);
  if (!error) return "ok";
  const message = error.message ?? "";
  if (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("case_owner")
  ) {
    return "missing";
  }
  throw new Error(error.message);
}

export type DualEquipmentFields = {
  equipment_name_2: string;
  inspection_type_2: string;
  equipment2_member_ids: string[];
};

export type EquipmentUnitWrite = {
  unit_index: number;
  equipment_name: string;
  machine_number?: string;
  facility_name?: string;
  inspection_type: string;
  member_ids: string[];
  machine_key?: string;
  schedule_changed?: boolean;
  schedule_changed_reason?: string;
};

export async function writeDualEquipment(
  supabase: SupabaseClient,
  ids: string[],
  fields: DualEquipmentFields
): Promise<"ok" | "missing"> {
  if (ids.length === 0) return "ok";
  const { error } = await supabase
    .from("schedules")
    .update({
      equipment_name_2: fields.equipment_name_2,
      inspection_type_2: fields.inspection_type_2,
      equipment2_member_ids: fields.equipment2_member_ids,
    })
    .in("id", ids);
  if (!error) return "ok";
  const message = error.message ?? "";
  if (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("equipment_name_2") ||
    message.includes("inspection_type_2") ||
    message.includes("equipment2_member_ids")
  ) {
    return "missing";
  }
  throw new Error(error.message);
}

export function isMissingDualEquipmentColumn(error: {
  message?: string;
  code?: string;
} | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("equipment_name_2") ||
    message.includes("inspection_type_2") ||
    message.includes("equipment2_member_ids")
  );
}

function isMissingEquipmentUnitsTable(error: {
  message?: string;
  code?: string;
} | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    message.includes("schedule_equipment_units") ||
    message.includes("does not exist")
  );
}

/** 039 未適用なら missing。読み取り専用 */
export async function loadEquipmentUnitsByScheduleIds(
  supabase: SupabaseClient,
  scheduleIds: string[]
): Promise<{ status: "ok" | "missing"; bySchedule: Map<string, EquipmentUnitWrite[]> }> {
  const bySchedule = new Map<string, EquipmentUnitWrite[]>();
  if (scheduleIds.length === 0) return { status: "ok", bySchedule };
  const withChanged = await supabase
    .from("schedule_equipment_units")
    .select("schedule_id,unit_index,equipment_name,machine_number,facility_name,inspection_type,member_ids,machine_key,schedule_changed,schedule_changed_reason,moved_at,deleted_at")
    .in("schedule_id", scheduleIds)
    .is("moved_at", null)
    .is("deleted_at", null)
    .order("unit_index", { ascending: true });
  let data: Array<Record<string, unknown>> | null = withChanged.data as Array<Record<string, unknown>> | null;
  let error = withChanged.error;
  if (error && (error.code === "42703" || /deleted_at/.test(error.message))) {
    const withoutDeleted = await supabase
      .from("schedule_equipment_units")
      .select("schedule_id,unit_index,equipment_name,machine_number,facility_name,inspection_type,member_ids,machine_key,schedule_changed,schedule_changed_reason,moved_at")
      .in("schedule_id", scheduleIds)
      .is("moved_at", null)
      .order("unit_index", { ascending: true });
    data = withoutDeleted.data as Array<Record<string, unknown>> | null;
    error = withoutDeleted.error;
  }
  if (error && (error.code === "42703" || /schedule_changed|moved_at/.test(error.message))) {
    const withFacility = await supabase
      .from("schedule_equipment_units")
      .select("schedule_id,unit_index,equipment_name,machine_number,facility_name,inspection_type,member_ids,machine_key")
      .in("schedule_id", scheduleIds)
      .order("unit_index", { ascending: true });
    data = withFacility.data as Array<Record<string, unknown>> | null;
    error = withFacility.error;
  }
  if (error && (error.code === "42703" || error.message.includes("facility_name"))) {
    const withNumber = await supabase
      .from("schedule_equipment_units")
      .select("schedule_id,unit_index,equipment_name,machine_number,inspection_type,member_ids,machine_key")
      .in("schedule_id", scheduleIds)
      .order("unit_index", { ascending: true });
    data = withNumber.data as Array<Record<string, unknown>> | null;
    error = withNumber.error;
  }
  if (error && (error.code === "42703" || error.message.includes("machine_number"))) {
    const withKey = await supabase
      .from("schedule_equipment_units")
      .select("schedule_id,unit_index,equipment_name,inspection_type,member_ids,machine_key")
      .in("schedule_id", scheduleIds)
      .order("unit_index", { ascending: true });
    data = withKey.data as Array<Record<string, unknown>> | null;
    error = withKey.error;
  }
  if (error && (error.code === "42703" || error.message.includes("machine_key"))) {
    const withoutKey = await supabase
      .from("schedule_equipment_units")
      .select("schedule_id,unit_index,equipment_name,inspection_type,member_ids")
      .in("schedule_id", scheduleIds)
      .order("unit_index", { ascending: true });
    data = withoutKey.data as Array<Record<string, unknown>> | null;
    error = withoutKey.error;
  }
  if (error) {
    if (isMissingEquipmentUnitsTable(error)) {
      return { status: "missing", bySchedule };
    }
    throw new Error(error.message);
  }
  for (const row of data ?? []) {
    const item = row as {
      schedule_id: string;
      unit_index: number;
      equipment_name: string;
      machine_number?: string | null;
      facility_name?: string | null;
      inspection_type: string;
      member_ids: string[] | null;
      machine_key?: string | null;
      schedule_changed?: boolean | null;
      schedule_changed_reason?: string | null;
      moved_at?: string | null;
      deleted_at?: string | null;
    };
    if (item.moved_at || item.deleted_at) continue;
    const list = bySchedule.get(item.schedule_id) ?? [];
    list.push({
      unit_index: Number(item.unit_index),
      equipment_name: String(item.equipment_name ?? ""),
      machine_number: String(item.machine_number ?? ""),
      facility_name: String(item.facility_name ?? ""),
      inspection_type: String(item.inspection_type ?? ""),
      member_ids: Array.isArray(item.member_ids) ? item.member_ids : [],
      ...(item.machine_key ? { machine_key: String(item.machine_key) } : {}),
      schedule_changed: Boolean(item.schedule_changed),
      schedule_changed_reason: String(item.schedule_changed_reason ?? ""),
    });
    bySchedule.set(item.schedule_id, list);
  }
  return { status: "ok", bySchedule };
}

function unitsRpcPayload(units: EquipmentUnitWrite[], includeKeys: boolean) {
  return units.map((unit) => ({
    unit_index: unit.unit_index,
    equipment_name: unit.equipment_name,
    machine_number: unit.machine_number ?? "",
    facility_name: unit.facility_name ?? "",
    inspection_type: unit.inspection_type,
    member_ids: unit.member_ids,
    schedule_changed: Boolean(unit.schedule_changed),
    schedule_changed_reason: unit.schedule_changed ? String(unit.schedule_changed_reason ?? "") : "",
    ...(includeKeys && unit.machine_key ? { machine_key: unit.machine_key } : {}),
  }));
}

function isMissingEquipmentUnitsRpc(error: {
  message?: string;
  code?: string;
} | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    isMissingEquipmentUnitsTable(error) ||
    error.code === "PGRST202" ||
    message.includes("replace_schedule_equipment_units") ||
    message.includes("save_schedule_with_equipment_units") ||
    message.includes("Could not find the function")
  );
}

/**
 * 各予定の機器スロットを全置換（RPC・同一トランザクション）。
 * 互換列 *_2 も RPC 内で同期する。039 未適用なら missing。
 */
export async function writeEquipmentUnits(
  supabase: SupabaseClient,
  ids: string[],
  units: EquipmentUnitWrite[]
): Promise<"ok" | "missing"> {
  if (ids.length === 0) return "ok";
  const { error } = await supabase.rpc("replace_schedule_equipment_units", {
    p_schedule_ids: ids,
    // 複数日へ同じ配列を書くときはキーを送らない。各日の既存キーは台番号で維持する。
    p_units: unitsRpcPayload(units, ids.length === 1),
  });
  if (!error) return "ok";
  if (isMissingEquipmentUnitsRpc(error)) return "missing";
  throw new Error(error.message);
}

/**
 * 予定本体・共通担当・機器を同一トランザクションで保存。
 * 039 未適用なら missing（呼び出し側で save_schedule にフォールバック）。
 */
export async function saveScheduleWithEquipmentUnits(
  supabase: SupabaseClient,
  id: string | null,
  schedule: Record<string, unknown>,
  memberIds: string[],
  units: EquipmentUnitWrite[]
): Promise<{ status: "ok"; id: string } | { status: "missing" }> {
  const { data, error } = await supabase.rpc("save_schedule_with_equipment_units", {
    p_id: id,
    p_schedule: schedule,
    p_member_ids: memberIds,
    p_equipment_units: unitsRpcPayload(units, true),
  });
  if (!error) return { status: "ok", id: data as string };
  if (isMissingEquipmentUnitsRpc(error)) return { status: "missing" };
  const failure = new Error(error.message) as Error & { code?: string };
  failure.code = error.code;
  throw failure;
}

export async function readSeriesId(
  supabase: SupabaseClient,
  id: string
): Promise<string | null> {
  const { data, error } = await supabase.from("schedules").select("series_id").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return (data as { series_id: string | null }).series_id ?? null;
}
