/**
 * 会社の営業日判定。
 * 優先順位:
 *   1. 管理者の個別上書き（最優先）
 *   2. 国民の祝日（振替休日・国民の休日含む）→ 原則休業
 *   3. 既定: 月〜金＝営業日、第1・第3土曜＝営業日、その他の土日＝休日
 * 祝日と第1・第3土曜が重なる場合は祝日を優先（休業）。
 * 登録済み予定は営業日設定の変更では直さない（呼び出し側の責務）。
 */

import { isNationalHoliday } from "@/lib/schedule/national-holidays";

export type BusinessDayOverride = {
  /** YYYY-MM-DD */
  override_date: string;
  is_business_day: boolean;
  note: string;
};

export type BusinessDayOverridesMap = Record<string, BusinessDayOverride>;

function parseDateKey(key: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

/** 日曜=0 … 土曜=6（Asia/Tokyo の暦日として UTC 日付部品を使う） */
export function weekdayOfDateKey(dateKey: string): number {
  const parts = parseDateKey(dateKey);
  if (!parts) return 0;
  return new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
}

/** その月の第何土曜か（1始まり）。土曜以外は 0 */
export function saturdayOrdinalInMonth(dateKey: string): number {
  const parts = parseDateKey(dateKey);
  if (!parts) return 0;
  if (weekdayOfDateKey(dateKey) !== 6) return 0;
  return Math.floor((parts.d - 1) / 7) + 1;
}

/** 個別上書きを除いた既定ルール */
export function isDefaultBusinessDay(dateKey: string): boolean {
  const weekday = weekdayOfDateKey(dateKey);
  if (weekday >= 1 && weekday <= 5) return true;
  if (weekday === 0) return false;
  const ordinal = saturdayOrdinalInMonth(dateKey);
  return ordinal === 1 || ordinal === 3;
}

export function isBusinessDay(
  dateKey: string,
  overrides: BusinessDayOverridesMap | null | undefined
): boolean {
  const override = overrides?.[dateKey];
  if (override) return override.is_business_day;
  if (isNationalHoliday(dateKey)) return false;
  return isDefaultBusinessDay(dateKey);
}

export function addDateKey(key: string, days: number): string {
  const parts = parseDateKey(key);
  if (!parts) return key;
  const date = new Date(Date.UTC(parts.y, parts.m - 1, parts.d + days));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

const MAX_SERIES_DAYS = 31;
const MAX_SCAN_DAYS = 120;

/**
 * 開始〜終了のあいだの営業日だけを返す（休日は除く）。
 * includeHolidayDates に入れた日は休日でも作業日に含める。
 */
export function workDatesBetween(
  start: string,
  end: string,
  overrides?: BusinessDayOverridesMap | null,
  includeHolidayDates: string[] = []
): string[] | null {
  if (end < start) return null;
  const include = new Set(includeHolidayDates.filter(Boolean));
  const dates: string[] = [];
  let current = start;
  let scanned = 0;
  while (current <= end) {
    scanned += 1;
    if (scanned > MAX_SCAN_DAYS) return null;
    if (isBusinessDay(current, overrides) || include.has(current)) {
      dates.push(current);
      if (dates.length > MAX_SERIES_DAYS) return null;
    }
    current = addDateKey(current, 1);
  }
  return dates;
}

/** 期間内の休日（営業日でない日）一覧 */
export function holidayDatesBetween(
  start: string,
  end: string,
  overrides?: BusinessDayOverridesMap | null
): string[] {
  if (end < start) return [];
  const holidays: string[] = [];
  let current = start;
  let scanned = 0;
  while (current <= end) {
    scanned += 1;
    if (scanned > MAX_SCAN_DAYS) break;
    if (!isBusinessDay(current, overrides)) holidays.push(current);
    current = addDateKey(current, 1);
  }
  return holidays;
}

export function weekdayLabelJa(dateKey: string): string {
  return ["日", "月", "火", "水", "木", "金", "土"][weekdayOfDateKey(dateKey)] ?? "";
}
