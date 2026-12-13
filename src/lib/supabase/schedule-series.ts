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
  const { data, error } = await supabase
    .from("schedules")
    .select("id,schedule_date,series_id")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return [];
  const row = data as SeriesRow;
  if (!row.series_id) return [row];
  const siblings = await supabase
    .from("schedules")
    .select("id,schedule_date,series_id")
    .eq("series_id", row.series_id);
  if (siblings.error) throw new Error(siblings.error.message);
  return (siblings.data ?? []) as SeriesRow[];
}

export async function replaceAssignments(
  supabase: SupabaseClient,
  scheduleId: string,
  memberIds: string[]
): Promise<void> {
  const removed = await supabase.from("schedule_assignments").delete().eq("schedule_id", scheduleId);
  if (removed.error) throw new Error(removed.error.message);
  const unique = [...new Set(memberIds)];
  if (unique.length === 0) return;
  const inserted = await supabase.from("schedule_assignments").insert(
    unique.map((memberId) => ({ schedule_id: scheduleId, member_id: memberId }))
  );
  if (inserted.error) throw new Error(inserted.error.message);
}

export async function syncSeriesMembers(
  supabase: SupabaseClient,
  scheduleId: string,
  memberIds: string[]
): Promise<void> {
  const rows = await loadSeriesRows(supabase, scheduleId);
  for (const row of rows) {
    if (row.id === scheduleId) continue;
    await replaceAssignments(supabase, row.id, memberIds);
  }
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

export async function readSeriesId(
  supabase: SupabaseClient,
  id: string
): Promise<string | null> {
  const { data, error } = await supabase.from("schedules").select("series_id").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return (data as { series_id: string | null }).series_id ?? null;
}
