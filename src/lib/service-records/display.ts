import { expandUndatedCalendarDays } from "@/lib/service-records/past-calendar";
import type { ServiceRecord } from "@/lib/service-records/types";
import { isValidDateKey } from "@/lib/utils/schedule-date";

export function displayWorkDate(
  row: Pick<ServiceRecord, "work_date" | "work_date_text">
): string {
  const text = (row.work_date_text ?? "").trim();
  if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return row.work_date ?? text;
}

/** 推測せず、確定している作業日だけを返す。範囲表記などは使わない。 */
export function confirmedWorkDate(
  row: Pick<ServiceRecord, "work_date" | "work_date_text">
): string | null {
  if (isValidDateKey(row.work_date)) return row.work_date;
  const text = (row.work_date_text ?? "").trim();
  if (isValidDateKey(text)) return text;
  return null;
}

/** 複数日表記から、意味が取れる日付一覧。元の表記は変えない。 */
export function clearWorkDateRange(
  row: Pick<ServiceRecord, "work_date" | "work_date_text" | "source_month">
): string[] | null {
  if (confirmedWorkDate(row)) return null;
  return expandUndatedCalendarDays(row.work_date_text ?? "", row.source_month ?? "");
}

/** 並び順用。複数日は先頭日。取れないときは従来どおり。 */
export function sortWorkDate(
  row: Pick<ServiceRecord, "work_date" | "work_date_text" | "source_month">
): string {
  const confirmed = confirmedWorkDate(row);
  if (confirmed) return confirmed;
  const range = clearWorkDateRange(row);
  if (range && range.length > 0) return range[0];
  return row.work_date ?? row.source_month ?? "";
}

/** 日本時間の明日以降なら true。複数日は最終日で判定する。日付未確定は false。 */
export function isFutureServiceRecordDate(
  row: Pick<ServiceRecord, "work_date" | "work_date_text" | "source_month">,
  today: string
): boolean {
  const confirmed = confirmedWorkDate(row);
  if (confirmed) return confirmed > today;
  const range = clearWorkDateRange(row);
  if (!range || range.length === 0) return false;
  return range[range.length - 1] > today;
}

export function recordMonthKey(
  row: Pick<ServiceRecord, "work_date" | "source_month">
): string {
  if (row.work_date) return row.work_date.slice(0, 7);
  return row.source_month ?? "";
}
