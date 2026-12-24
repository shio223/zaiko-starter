export const SCHEDULE_VISIT_KINDS = ["customer", "delivery", "patrol"] as const;
export type ScheduleVisitKind = (typeof SCHEDULE_VISIT_KINDS)[number];

export function normalizeVisitKind(value: unknown): ScheduleVisitKind {
  if (value === "delivery" || value === "patrol") return value;
  return "customer";
}

export function visitKindLabel(kind: ScheduleVisitKind | null | undefined): string {
  if (kind === "delivery") return "納品";
  if (kind === "patrol") return "巡回";
  return "お客様先";
}

export function categoryFromVisitKind(kind: ScheduleVisitKind | null | undefined): string {
  if (kind === "delivery") return "納品";
  if (kind === "patrol") return "巡回";
  return "";
}
