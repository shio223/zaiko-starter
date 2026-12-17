import { addDays } from "@/lib/utils/schedule-date";

/**
 * 月間予定を開いたときの縦位置。
 * 同じ意図（同じ月・同じ「今日」操作）では再取得や編集のあと動かさない。
 */
export function monthAutoScrollAction(input: {
  monthKey: string;
  currentMonth: string;
  positionedKey: string;
  intentKey: string;
}): "today" | "start" | "none" {
  if (input.positionedKey === input.intentKey) return "none";
  if (input.monthKey === input.currentMonth) return "today";
  return "start";
}

/** 今月を開いたとき、画面上部に置く日付。今日の2日前。月初より前にはしない。 */
export function monthScrollAnchorDate(today: string, monthKey: string): string {
  const monthStart = `${monthKey}-01`;
  const anchor = addDays(today, -2);
  return anchor < monthStart ? monthStart : anchor;
}
