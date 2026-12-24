/** Excel実績を正式記録とする期間。この期間の予定同期は実績本文を作らない・上書きしない。 */
export const EXCEL_OFFICIAL_FROM = "2025-06-01";
export const EXCEL_OFFICIAL_TO = "2026-12-23";

/** 過去の月間予定へ表示専用チケットを出す期間。 */
export const PAST_CALENDAR_FROM = "2025-06-01";
export const PAST_CALENDAR_TO = "2026-11-29";

/** カレンダー自動連携を始める日。これより前は Excel 移行と手動追加を正とする。 */
export const CALENDAR_SYNC_FROM = "2026-12-24";

export function isExcelOfficialDate(date: string): boolean {
  return date >= EXCEL_OFFICIAL_FROM && date <= EXCEL_OFFICIAL_TO;
}

/** 12/23以前のカレンダー由来実績は、重複判定にかかわらず一覧へ出さない。 */
export function isHiddenCalendarDerivedRecord(row: {
  source_kind?: string;
  work_date?: string | null;
}): boolean {
  if (row.source_kind !== "visit" && row.source_kind !== "emergency") return false;
  const date = row.work_date ?? "";
  return Boolean(date) && date <= EXCEL_OFFICIAL_TO;
}

export function isPastCalendarDate(date: string): boolean {
  return date >= PAST_CALENDAR_FROM && date <= PAST_CALENDAR_TO;
}

export function rangeOverlapsPastCalendar(fromDate: string, toDate: string): boolean {
  return fromDate <= PAST_CALENDAR_TO && toDate >= PAST_CALENDAR_FROM;
}
