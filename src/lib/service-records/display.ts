import type { ServiceRecord } from "@/lib/service-records/types";

export function displayWorkDate(
  row: Pick<ServiceRecord, "work_date" | "work_date_text">
): string {
  const text = (row.work_date_text ?? "").trim();
  if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return row.work_date ?? text;
}

export function recordMonthKey(
  row: Pick<ServiceRecord, "work_date" | "source_month">
): string {
  if (row.work_date) return row.work_date.slice(0, 7);
  return row.source_month ?? "";
}
