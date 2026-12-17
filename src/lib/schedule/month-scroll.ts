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
