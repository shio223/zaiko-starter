export type DayOffPeriod = "all_day" | "am" | "pm";

export const DAY_OFF_PERIODS: { value: DayOffPeriod; label: string }[] = [
  { value: "all_day", label: "終日" },
  { value: "am", label: "AM" },
  { value: "pm", label: "PM" },
];

export function normalizeDayOffPeriod(value: unknown): DayOffPeriod {
  if (value === "am" || value === "pm" || value === "all_day") return value;
  return "all_day";
}

export function dayOffPeriodLabel(value: unknown): string {
  const period = normalizeDayOffPeriod(value);
  if (period === "am") return "AM";
  if (period === "pm") return "PM";
  return "終日";
}

/** 終日は名前のみ。AM / PM のときだけ括弧を付ける */
export function formatDayOffName(name: string, period: unknown): string {
  const normalized = normalizeDayOffPeriod(period);
  if (normalized === "am") return `${name}（AM）`;
  if (normalized === "pm") return `${name}（PM）`;
  return name;
}

/** マグネット用。終日は null（名前だけ表示） */
export function dayOffPeriodBadge(period: unknown): "AM" | "PM" | null {
  const normalized = normalizeDayOffPeriod(period);
  if (normalized === "am") return "AM";
  if (normalized === "pm") return "PM";
  return null;
}

/** AM・PM の休み希望は、終日の予定割り当てを一律には警告対象にしない */
export function dayOffConflictsWithSchedule(
  period: unknown,
  schedule: { start_time: string | null; end_time: string | null }
): boolean {
  const normalized = normalizeDayOffPeriod(period);
  if (normalized === "all_day") return true;
  if (!schedule.start_time && !schedule.end_time) return false;
  const start = schedule.start_time ?? "00:00";
  const end = schedule.end_time ?? "23:59";
  if (normalized === "am") return start < "12:00";
  return end > "12:00";
}
