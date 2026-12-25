import { getEquipmentUnits } from "@/lib/schedule/equipment-units";
import { normalizeVisitKind, type ScheduleVisitKind } from "@/lib/schedule/visit-kind";
import type { Schedule, ScheduleEquipmentUnit } from "@/lib/types/schedule";

/** 貼り付け用の下書き。保存するまでは予定を作らない。 */
export type TicketCopyDraft = {
  schedule_date: string;
  customer_name: string;
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  member_ids: string[];
  equipment_units: ScheduleEquipmentUnit[];
  is_tentative: boolean;
  is_remaining: boolean;
  preferred_month?: number | null;
  parts_waiting?: boolean;
  visit_kind?: ScheduleVisitKind;
  copied: true;
};

export function ticketCopyDraft(schedule: Schedule, date: string): TicketCopyDraft | null {
  if (schedule.entry_type !== "visit") return null;
  const units = getEquipmentUnits(schedule).map((unit) => ({
    unit_index: unit.unit_index,
    equipment_name: unit.equipment_name,
    machine_number: unit.machine_number ?? "",
    facility_name: unit.facility_name ?? "",
    inspection_type: unit.inspection_type,
    member_ids: [] as string[],
    schedule_changed: Boolean(unit.schedule_changed),
    schedule_changed_reason: unit.schedule_changed ? String(unit.schedule_changed_reason ?? "") : "",
  }));
  return {
    schedule_date: date,
    customer_name: schedule.customer_name ?? "",
    site_name: schedule.site_name ?? "",
    equipment_name: units[0]?.equipment_name ?? "",
    inspection_type: units[0]?.inspection_type ?? "",
    member_ids: [],
    equipment_units: units,
    is_tentative: Boolean(schedule.is_tentative),
    is_remaining: Boolean(schedule.is_remaining),
    preferred_month: schedule.preferred_month ?? null,
    parts_waiting: Boolean(schedule.parts_waiting),
    visit_kind: normalizeVisitKind(schedule.visit_kind),
    copied: true,
  };
}
