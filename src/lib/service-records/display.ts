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

/** 日本時間の昨日以前なら true。日付未確定は false。 */
export function isPastServiceRecordDate(
  row: Pick<ServiceRecord, "work_date" | "work_date_text">,
  today: string
): boolean {
  const date = confirmedWorkDate(row);
  return date !== null && date < today;
}

export function recordMonthKey(
  row: Pick<ServiceRecord, "work_date" | "source_month">
): string {
  if (row.work_date) return row.work_date.slice(0, 7);
  return row.source_month ?? "";
}
