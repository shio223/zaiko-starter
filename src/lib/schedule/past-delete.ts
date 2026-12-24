import { todayDateKey } from "@/lib/utils/schedule-date";

/** 日本時間で昨日以前なら true。今日と未来は削除できる。 */
export function isPastScheduleDate(date: string, today = todayDateKey()): boolean {
  return Boolean(date) && date < today;
}

export const PAST_SCHEDULE_DELETE_MESSAGE = "昨日以前の予定は削除できません。";
export const PAST_SCHEDULE_DATE_MESSAGE = "昨日以前の予定の日付は変更できません。";
