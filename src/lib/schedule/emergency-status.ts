import type { ScheduleEmergency } from "@/lib/types/schedule";

/** DB schedule_emergencies.status（036）。origin とは独立 */
export type EmergencyResponseStatus = "not_started" | "in_progress" | "returned";

const STATUS_LABEL: Record<EmergencyResponseStatus, string> = {
  not_started: "未対応",
  in_progress: "対応中",
  returned: "帰社済",
};

export function normalizeEmergencyStatus(value: unknown): EmergencyResponseStatus | null {
  if (value === "not_started" || value === "in_progress" || value === "returned") {
    return value;
  }
  return null;
}

/**
 * 対応ステータスを返す。
 * - 036 以降: DB の status を正とする（origin は見ない）
 * - 036 未適用: returned_at のみ（従来どおり未帰社=対応中）
 */
export function emergencyResponseStatus(emergency: ScheduleEmergency): EmergencyResponseStatus {
  const fromDb = normalizeEmergencyStatus(emergency.status);
  if (fromDb) return fromDb;
  return emergency.returned_at ? "returned" : "in_progress";
}

export function emergencyResponseStatusLabel(emergency: ScheduleEmergency): string {
  return STATUS_LABEL[emergencyResponseStatus(emergency)];
}

export function isEmergencyReturned(emergency: ScheduleEmergency): boolean {
  return emergencyResponseStatus(emergency) === "returned";
}

export function isEmergencyInProgress(emergency: ScheduleEmergency): boolean {
  return emergencyResponseStatus(emergency) === "in_progress";
}

export function isEmergencyNotStarted(emergency: ScheduleEmergency): boolean {
  return emergencyResponseStatus(emergency) === "not_started";
}
