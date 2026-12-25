import type { SupabaseClient } from "@supabase/supabase-js";
import { clampInt, escapeIlikePattern } from "@/lib/bff/guard";
import type { CalendarTrashRow } from "@/lib/schedule/calendar-trash-shared";

export type { CalendarTrashRow };
export { TRASH_KIND_LABELS } from "@/lib/schedule/calendar-trash-shared";

export async function listCalendarTrash(
  supabase: SupabaseClient,
  query: {
    from?: string | null;
    to?: string | null;
    kind?: string | null;
    operatorName?: string | null;
    keyword?: string | null;
    page?: number;
    pageSize?: number;
  }
): Promise<{ rows: CalendarTrashRow[]; total: number; page: number; pageSize: number }> {
  const pageSize = clampInt(String(query.pageSize ?? 50), 50, 1, 200);
  const page = clampInt(String(query.page ?? 1), 1, 1, 100000);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let builder = supabase
    .from("calendar_deletions")
    .select(
      "id,deleted_at,target_kind,target_id,related_ids,customer_name,work_date,equipment_summary,snapshot,device_id,device_name,operator_name,extension_number,deleted_by,restored_at",
      { count: "exact" }
    )
    .is("restored_at", null);
  if (query.from) builder = builder.gte("deleted_at", query.from);
  if (query.to) builder = builder.lte("deleted_at", query.to);
  if (query.kind?.trim()) builder = builder.eq("target_kind", query.kind.trim());
  if (query.operatorName?.trim()) {
    builder = builder.ilike("operator_name", `%${escapeIlikePattern(query.operatorName.trim())}%`);
  }
  if (query.keyword?.trim()) {
    const raw = query.keyword.trim();
    const key = escapeIlikePattern(raw);
    const parts = [
      `customer_name.ilike.%${key}%`,
      `device_name.ilike.%${key}%`,
      `operator_name.ilike.%${key}%`,
      `deleted_by.ilike.%${key}%`,
      `search_text.ilike.%${key}%`,
    ];
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) parts.push(`work_date.eq.${raw}`);
    builder = builder.or(parts.join(","));
  }
  let { data, error, count } = await builder
    .order("deleted_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);
  if (error && /search_text/.test(error.message ?? "") && query.keyword?.trim()) {
    const raw = query.keyword.trim();
    const key = escapeIlikePattern(raw);
    let fallback = supabase
      .from("calendar_deletions")
      .select(
        "id,deleted_at,target_kind,target_id,related_ids,customer_name,work_date,equipment_summary,snapshot,device_id,device_name,operator_name,extension_number,deleted_by,restored_at",
        { count: "exact" }
      )
      .is("restored_at", null);
    if (query.from) fallback = fallback.gte("deleted_at", query.from);
    if (query.to) fallback = fallback.lte("deleted_at", query.to);
    if (query.kind?.trim()) fallback = fallback.eq("target_kind", query.kind.trim());
    if (query.operatorName?.trim()) {
      fallback = fallback.ilike("operator_name", `%${escapeIlikePattern(query.operatorName.trim())}%`);
    }
    fallback = fallback.or(
      `customer_name.ilike.%${key}%,device_name.ilike.%${key}%,operator_name.ilike.%${key}%,deleted_by.ilike.%${key}%`
    );
    const retried = await fallback
      .order("deleted_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);
    data = retried.data;
    error = retried.error;
    count = retried.count;
  }
  if (error) throw new Error(error.message);
  return {
    rows: (data ?? []) as CalendarTrashRow[],
    total: count ?? 0,
    page,
    pageSize,
  };
}

export async function previewCalendarRestore(
  supabase: SupabaseClient,
  id: string
): Promise<{ row: CalendarTrashRow; impact: string[]; conflict: string | null }> {
  const current = await supabase.from("calendar_deletions").select("*").eq("id", id).maybeSingle();
  if (current.error) throw new Error(current.error.message);
  if (!current.data) throw new Error("削除履歴が見つかりません。");
  const row = current.data as CalendarTrashRow;
  if (row.restored_at) {
    return { row, impact: [], conflict: "この削除はすでに復元済みです。" };
  }

  const impact: string[] = [];
  let conflict: string | null = null;
  const related = row.related_ids ?? {};
  const scheduleIds = Array.isArray(related.schedule_ids)
    ? related.schedule_ids.filter((item): item is string => typeof item === "string")
    : [row.target_id];

  if (row.target_kind === "schedule" || row.target_kind === "series" || row.target_kind === "series_day") {
    impact.push(`予定 ${scheduleIds.length}件を元のIDのまま再表示します。`);
    impact.push("サービス実績の手動削除・手動修正値は変更しません。");
    for (const scheduleId of scheduleIds) {
      const schedule = await supabase
        .from("schedules")
        .select("id,deleted_at,series_id,schedule_date,customer_name")
        .eq("id", scheduleId)
        .maybeSingle();
      if (!schedule.data) {
        conflict = "元の予定が見つからないため復元できません。";
        break;
      }
      const item = schedule.data as {
        deleted_at?: string | null;
        series_id?: string | null;
        schedule_date?: string;
      };
      if (!item.deleted_at) {
        conflict = "対象の予定はすでに表示中のため復元できません。";
        break;
      }
      if (item.series_id && item.schedule_date) {
        const clash = await supabase
          .from("schedules")
          .select("id")
          .eq("series_id", item.series_id)
          .eq("schedule_date", item.schedule_date)
          .is("deleted_at", null)
          .neq("id", scheduleId)
          .limit(1);
        if ((clash.data ?? []).length > 0) {
          conflict = "同じ連続予定の同じ日に別の予定があるため復元できません。";
          break;
        }
      }
      const liveUnits = await supabase
        .from("schedule_equipment_units")
        .select("id")
        .eq("schedule_id", scheduleId)
        .is("moved_at", null)
        .is("deleted_at", null)
        .limit(1);
      const heldFromSchedule = await supabase
        .from("held_works")
        .select("id")
        .eq("source_schedule_id", scheduleId)
        .is("deleted_at", null)
        .limit(1);
      if ((liveUnits.data ?? []).length === 0 && (heldFromSchedule.data ?? []).length > 0) {
        conflict = "機器が保留工事へ移されているため、この予定は復元できません。";
        break;
      }
    }
  } else if (row.target_kind === "unit") {
    impact.push("削除した機器を元のIDのまま予定へ戻します。");
    impact.push("他の機器の内容は変えません。");
    const unit = await supabase
      .from("schedule_equipment_units")
      .select("id,schedule_id,machine_key,deleted_at,moved_at")
      .eq("id", row.target_id)
      .maybeSingle();
    if (!unit.data) conflict = "元の機器が見つからないため復元できません。";
    else {
      const item = unit.data as {
        schedule_id: string;
        machine_key: string;
        deleted_at?: string | null;
        moved_at?: string | null;
      };
      if (item.moved_at) conflict = "この機器は保留工事へ移されているため復元できません。";
      if (!item.deleted_at) conflict = "対象の機器はすでに表示中のため復元できません。";
      const schedule = await supabase
        .from("schedules")
        .select("id,deleted_at")
        .eq("id", item.schedule_id)
        .maybeSingle();
      if (!schedule.data || (schedule.data as { deleted_at?: string | null }).deleted_at) {
        conflict = "予定が削除されているため、先に予定を復元してください。";
      }
      const live = await supabase
        .from("schedule_equipment_units")
        .select("id")
        .eq("schedule_id", item.schedule_id)
        .eq("machine_key", item.machine_key)
        .is("deleted_at", null)
        .neq("id", row.target_id)
        .limit(1);
      if ((live.data ?? []).length > 0) {
        conflict = "同じ機器がすでに予定にあるため復元できません。";
      }
    }
  } else if (row.target_kind === "held_work") {
    impact.push("保留工事を元のIDのまま再表示します。");
    const held = await supabase
      .from("held_works")
      .select("id,deleted_at,source_schedule_id,source_machine_key")
      .eq("id", row.target_id)
      .maybeSingle();
    if (!held.data) conflict = "元の保留工事が見つからないため復元できません。";
    else if (!(held.data as { deleted_at?: string | null }).deleted_at) {
      conflict = "対象の保留工事はすでに表示中のため復元できません。";
    } else {
      const item = held.data as {
        source_schedule_id?: string | null;
        source_machine_key?: string | null;
      };
      if (item.source_schedule_id && item.source_machine_key) {
        const clash = await supabase
          .from("held_works")
          .select("id")
          .eq("source_schedule_id", item.source_schedule_id)
          .eq("source_machine_key", item.source_machine_key)
          .is("deleted_at", null)
          .neq("id", row.target_id)
          .limit(1);
        if ((clash.data ?? []).length > 0) {
          conflict = "同じ機器の保留工事がすでにあるため復元できません。";
        }
        const liveUnit = await supabase
          .from("schedule_equipment_units")
          .select("id")
          .eq("schedule_id", item.source_schedule_id)
          .eq("machine_key", item.source_machine_key)
          .is("moved_at", null)
          .is("deleted_at", null)
          .limit(1);
        if ((liveUnit.data ?? []).length > 0) {
          conflict = "同じ機器が予定に戻っているため、保留工事は復元できません。";
        }
      }
    }
  } else if (row.target_kind === "emergency") {
    impact.push("突発対応を元のIDのまま再表示します。");
    impact.push("サービス実績の手動削除・手動修正値は変更しません。");
  }

  return { row, impact, conflict };
}
