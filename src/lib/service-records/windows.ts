/** Excel実績を正式記録とする期間。この期間の予定同期は実績本文を作らない・上書きしない。 */
export const EXCEL_OFFICIAL_FROM = "2025-06-01";
export const EXCEL_OFFICIAL_TO = "2026-12-23";

/** 過去の月間予定へ表示専用チケットを出す期間。 */
export const PAST_CALENDAR_FROM = "2025-06-01";
export const PAST_CALENDAR_TO = "2026-11-29";

export function isExcelOfficialDate(date: string): boolean {
  return date >= EXCEL_OFFICIAL_FROM && date <= EXCEL_OFFICIAL_TO;
}

export function isPastCalendarDate(date: string): boolean {
  return date >= PAST_CALENDAR_FROM && date <= PAST_CALENDAR_TO;
}

export function rangeOverlapsPastCalendar(fromDate: string, toDate: string): boolean {
  return fromDate <= PAST_CALENDAR_TO && toDate >= PAST_CALENDAR_FROM;
}
