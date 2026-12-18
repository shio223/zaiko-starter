import { weekdayOf } from "@/lib/utils/schedule-date";

/** 0=日 … 6=土。weekdayOf と同じ並び */
export const FIXED_OFF_WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"] as const;

export type FixedOffRule = {
  member_id: string;
  /** 0=日 … 6=土 */
  off_weekdays: number[];
  /** YYYY-MM-DD。この日以降だけ効く */
  effective_from: string;
};

export type FixedOffException = {
  member_id: string;
  work_date: string;
};

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeOffWeekdays(values: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const value of values) {
    if (!Number.isInteger(value) || value < 0 || value > 6) continue;
    unique.add(value);
  }
  return [...unique].sort((a, b) => a - b);
}

/** 社員IDと日付だけで判定する。名前は見ない */
export function isFixedOffOnDate(
  rule: FixedOffRule | undefined,
  date: string,
  exceptions: readonly FixedOffException[]
): boolean {
  if (!rule || !DATE_KEY.test(date) || !DATE_KEY.test(rule.effective_from)) return false;
  if (date < rule.effective_from) return false;
  if (!rule.off_weekdays.includes(weekdayOf(date))) return false;
  return !exceptions.some(
    (item) => item.member_id === rule.member_id && item.work_date === date
  );
}

export function fixedOffMemberIdsOnDate(
  date: string,
  rules: readonly FixedOffRule[],
  exceptions: readonly FixedOffException[]
): string[] {
  const ids: string[] = [];
  for (const rule of rules) {
    if (isFixedOffOnDate(rule, date, exceptions)) ids.push(rule.member_id);
  }
  return ids;
}

export function formatFixedOffWeekdays(weekdays: readonly number[]): string {
  const normalized = normalizeOffWeekdays(weekdays);
  if (normalized.length === 0) return "なし";
  return normalized.map((day) => FIXED_OFF_WEEKDAY_LABELS[day] ?? "").join("・");
}
