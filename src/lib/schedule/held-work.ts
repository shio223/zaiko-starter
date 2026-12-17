import { normalizeEquipmentUnits } from "@/lib/schedule/equipment-units";
import { workDatesBetween, type BusinessDayOverridesMap } from "@/lib/schedule/business-days";
import type { Schedule, ScheduleEquipmentUnit } from "@/lib/types/schedule";

export type HeldWork = {
  id: string;
  customer_name: string;
  site_name: string;
  notes: string;
  red_note: string;
  case_owner: string | null;
  is_tentative: boolean;
  is_remaining: boolean;
  member_ids: string[];
  equipment_units: ScheduleEquipmentUnit[];
  created_at: string;
  updated_at: string;
};

export type HeldWorkInput = Omit<HeldWork, "id" | "created_at" | "updated_at">;

export function emptyHeldWorkInput(): HeldWorkInput {
  return {
    customer_name: "",
    site_name: "",
    notes: "",
    red_note: "",
    case_owner: null,
    is_tentative: false,
    is_remaining: false,
    member_ids: [],
    equipment_units: normalizeEquipmentUnits([]),
  };
}

export function heldWorkError(input: Pick<HeldWorkInput, "customer_name" | "site_name">): string | null {
  if (!input.customer_name.trim() && !input.site_name.trim()) {
    return "出頭先または依頼者を入力してください。";
  }
  return null;
}

/** 日程確定で作る作業日。空や未確定の日付ではカレンダーへ出さない。 */
export function promoteWorkDates(
  start: string,
  end: string,
  multi: boolean,
  overrides?: BusinessDayOverridesMap | null
): string[] | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  if (!multi) return [start];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return null;
  const dates = workDatesBetween(start, end, overrides);
  if (!dates || dates.length === 0) {
    return start === end ? [start] : null;
  }
  return dates;
}

export function promoteDatesError(dates: string[] | null): string | null {
  if (!dates || dates.length === 0) return "日付を選んでください。カレンダーには入れません。";
  if (dates.length > 31) return "作業日は31日以内にしてください。";
  return null;
}

/** コピー用。担当者とハンコは通常コピーと同じく空にする側で落とす。 */
export function heldAsSchedule(work: HeldWork): Schedule {
  const units = normalizeEquipmentUnits(work.equipment_units);
  return {
    id: work.id,
    schedule_date: "",
    entry_type: "visit",
    customer_name: work.customer_name,
    site_name: work.site_name,
    equipment_name: units[0]?.equipment_name ?? "",
    inspection_type: units[0]?.inspection_type ?? "",
    equipment_name_2: units[1]?.equipment_name ?? "",
    inspection_type_2: units[1]?.inspection_type ?? "",
    equipment2_member_ids: units[1]?.member_ids ?? [],
    equipment_units: units,
    start_time: null,
    end_time: null,
    notes: work.notes,
    red_note: work.red_note,
    source_type: "manual",
    source_id: null,
    returned_at: null,
    is_factory_work: false,
    is_tentative: work.is_tentative,
    is_remaining: work.is_remaining,
    sales_completed: false,
    series_id: null,
    series_start: null,
    series_end: null,
    series_index: null,
    series_length: null,
    case_owner: work.case_owner,
    created_at: work.created_at,
    updated_at: work.updated_at,
    member_ids: work.member_ids,
  };
}
