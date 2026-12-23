/**
 * 突発の1行表示・繰り越し用（DB に毎日新規行は作らない）
 */
import {
  emergencyReceivedAt,
  formatEmergencyReceivedLabel,
  jstDateKeyFromIso,
} from "@/lib/schedule/emergency-received";
import { isEmergencyNotStarted } from "@/lib/schedule/emergency-status";
import type { Schedule, ScheduleEmergency } from "@/lib/types/schedule";

/** 表示日に対応開始／帰社した突発（土台の schedule_date が別日でもその日の配置に残す） */
export function isEmergencyActiveOnBoardDate(
  emergency: ScheduleEmergency,
  boardDate: string
): boolean {
  const started = jstDateKeyFromIso(emergency.started_at ?? null);
  if (started && started === boardDate) return true;
  const returned = jstDateKeyFromIso(emergency.returned_at ?? null);
  if (returned && returned === boardDate) return true;
  return false;
}

/**
 * 当日の予定一覧に無い突発を「追加行」として出すか。
 * - 未対応かつ受付日 < 表示日（繰り越し）
 * - 表示日に開始／帰社した（翌日対応の記録）
 */
export function isEmergencyBoardExtra(
  emergency: ScheduleEmergency,
  boardDate: string
): boolean {
  return isEmergencyCarryOver(emergency, boardDate) || isEmergencyActiveOnBoardDate(emergency, boardDate);
}

/** 突発行として表示するとき、行き先・機器・作業・担当は emergency を正とする */
export function scheduleWithEmergencyOverlay(
  schedule: Schedule,
  emergency: ScheduleEmergency
): Schedule {
  return {
    ...schedule,
    customer_name: emergency.customer_name,
    site_name: emergency.site_name,
    equipment_name: emergency.equipment_name,
    inspection_type: emergency.inspection_type,
    notes: emergency.notes || schedule.notes,
    member_ids: emergency.member_ids,
    returned_at: null,
    is_factory_work: false,
    is_remaining: false,
    sales_completed: false,
    sales_none: false,
    equipment_name_2: "",
    inspection_type_2: "",
    equipment2_member_ids: [],
    equipment_units: [],
  };
}

/** 繰り越し表示用の仮スケジュール（書き戻し禁止・表示のみ） */
export function synthesizeScheduleForCarryOver(
  emergency: ScheduleEmergency,
  boardDate: string,
  link?: Partial<
    Pick<Schedule, "case_owner" | "is_tentative" | "series_id" | "schedule_date" | "created_at">
  > | null
): Schedule {
  const received = emergencyReceivedAt(emergency);
  return {
    id: emergency.schedule_id,
    schedule_date: boardDate,
    entry_type: "visit",
    customer_name: emergency.customer_name,
    site_name: emergency.site_name,
    equipment_name: emergency.equipment_name,
    inspection_type: emergency.inspection_type,
    equipment_name_2: "",
    inspection_type_2: "",
    equipment2_member_ids: [],
    equipment_units: [],
    start_time: null,
    end_time: null,
    notes: emergency.notes,
    red_note: "",
    source_type: "manual",
    source_id: null,
    returned_at: null,
    is_factory_work: false,
    is_remaining: false,
    sales_completed: false,
    sales_none: false,
    is_tentative: link?.is_tentative ?? false,
    series_id: link?.series_id ?? null,
    series_start: null,
    series_end: null,
    series_index: null,
    series_length: null,
    case_owner: link?.case_owner ?? null,
    created_at: link?.created_at ?? received,
    updated_at: emergency.updated_at,
    member_ids: emergency.member_ids,
  };
}

export function isEmergencyCarryOver(
  emergency: ScheduleEmergency,
  boardDate: string
): boolean {
  if (!isEmergencyNotStarted(emergency)) return false;
  const key = jstDateKeyFromIso(emergencyReceivedAt(emergency));
  return Boolean(key && key < boardDate);
}

export function emergencyReceivedLabel(emergency: ScheduleEmergency): string | null {
  return formatEmergencyReceivedLabel(emergencyReceivedAt(emergency));
}

/** 繰り越しは受付日時が古い順 */
export function compareEmergenciesByReceivedAsc(a: ScheduleEmergency, b: ScheduleEmergency): number {
  const ta = new Date(emergencyReceivedAt(a)).getTime();
  const tb = new Date(emergencyReceivedAt(b)).getTime();
  if (ta !== tb) return ta - tb;
  return a.id.localeCompare(b.id);
}
