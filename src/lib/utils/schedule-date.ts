/**
 * スケジュール画面用の日付ユーティリティ
 *
 * 日付は "YYYY-MM-DD"（DateKey）、年月は "YYYY-MM"（MonthKey）の文字列で扱う。
 * 「今日」はサーバー（Vercel は UTC）でもずれないよう Asia/Tokyo で求める。
 */

const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"] as const;

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_KEY_PATTERN = /^\d{4}-\d{2}$/;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function buildDateKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function splitDateKey(key: string): { year: number; month: number; day: number } {
  const [year, month, day] = key.split("-").map(Number);
  return { year, month, day };
}

/** Asia/Tokyo の今日 */
export function todayDateKey(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** 日本時間の現在時刻。秒は含めず HH:mm で返す。 */
export function formatJstHm(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hourRaw = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minuteRaw = parts.find((part) => part.type === "minute")?.value ?? "00";
  const hour = hourRaw === "24" ? "00" : hourRaw.padStart(2, "0");
  const minute = minuteRaw.padStart(2, "0");
  return `${hour}:${minute}`;
}

export function isValidDateKey(value: string | null | undefined): value is string {
  if (!value || !DATE_KEY_PATTERN.test(value)) {
    return false;
  }
  const { year, month, day } = splitDateKey(value);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isValidMonthKey(value: string | null | undefined): value is string {
  if (!value || !MONTH_KEY_PATTERN.test(value)) {
    return false;
  }
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12;
}

export function addDays(key: string, days: number): string {
  const { year, month, day } = splitDateKey(key);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return buildDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** 0=日 … 6=土 */
export function weekdayOf(key: string): number {
  const { year, month, day } = splitDateKey(key);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function weekdayLabel(key: string): string {
  return WEEKDAY_LABELS[weekdayOf(key)];
}

/** 例: 10月22日（木） */
export function formatMonthDayWithWeekday(key: string): string {
  const { month, day } = splitDateKey(key);
  return `${month}月${day}日（${weekdayLabel(key)}）`;
}

/** 例: 2026年10月22日（木） */
export function formatFullDate(key: string): string {
  const { year } = splitDateKey(key);
  return `${year}年${formatMonthDayWithWeekday(key)}`;
}

export function dayOfMonth(key: string): number {
  return splitDateKey(key).day;
}

export function monthKeyOf(dateKey: string): string {
  return dateKey.slice(0, 7);
}

export function addMonths(monthKey: string, months: number): string {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const date = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`;
}

/** 例: 2026年10月 */
export function formatMonthKey(monthKey: string): string {
  return `${Number(monthKey.slice(0, 4))}年${Number(monthKey.slice(5, 7))}月`;
}

/** その月の全日付（1日〜末日） */
export function datesOfMonth(monthKey: string): string[] {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: lastDay }, (_, index) => buildDateKey(year, month, index + 1));
}

/** "09:00:00" / "09:00" → "9:00" */
export function formatTimeLabel(time: string | null): string {
  if (!time) {
    return "";
  }
  const [hour, minute] = time.split(":");
  return `${Number(hour)}:${minute}`;
}

/** 例: 9:00〜12:00 / 9:00〜 / 〜17:00 / 空文字 */
export function formatTimeRange(start: string | null, end: string | null): string {
  if (!start && !end) {
    return "";
  }
  return `${formatTimeLabel(start)}〜${formatTimeLabel(end)}`;
}
