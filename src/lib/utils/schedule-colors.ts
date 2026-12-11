import type { Schedule } from "@/lib/types/schedule";
import { seriesPosition } from "@/lib/schedule/series-display";

const CONTINUATION_COLORS = [
  "border-purple-200 border-l-purple-400 bg-purple-50 text-slate-900",
  "border-[#e4d7c3] border-l-[#c4b49a] bg-[#f7f3ea] text-slate-900",
  "border-[#ead9cc] border-l-[#d3b39a] bg-[#f8f1ea] text-slate-900",
] as const;

/** 帰社済みの予定は緑。複数日の2日目以降は淡い紫・ベージュ・くすみオレンジ。それ以外は青系 */
export function visitToneClass(schedule: Schedule, returned = Boolean(schedule.returned_at)): string {
  if (returned) {
    return "border-emerald-300 border-l-emerald-600 bg-emerald-50 text-emerald-950";
  }
  const position = seriesPosition(schedule);
  if (position && position.index > 1) {
    return CONTINUATION_COLORS[(position.index - 2) % CONTINUATION_COLORS.length];
  }
  return "border-sky-200 border-l-sky-500 bg-sky-50 text-slate-900";
}

export function visitLabelClass(schedule: Schedule, returned: boolean): string {
  if (returned) {
    return "border-r-emerald-600 bg-emerald-100";
  }
  const position = seriesPosition(schedule);
  if (position && position.index > 1) {
    if ((position.index - 2) % 3 === 0) return "bg-purple-50";
    if ((position.index - 2) % 3 === 1) return "bg-[#f7f3ea]";
    return "bg-[#f8f1ea]";
  }
  return "bg-sky-50";
}
