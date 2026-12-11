import type { Schedule } from "@/lib/types/schedule";

function daysBetween(start: string, end: string): number {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const from = Date.UTC(sy, sm - 1, sd);
  const to = Date.UTC(ey, em - 1, ed);
  return Math.round((to - from) / 86_400_000);
}

/** 複数日予定の何日目か。3日目以降も同じ案件として表示できるようにする */
export function seriesPosition(
  schedule: Pick<Schedule, "series_id" | "series_index" | "series_length" | "series_start" | "schedule_date">
): { index: number; length: number } | null {
  const length = schedule.series_length ?? 0;
  if (!schedule.series_id || length < 2) return null;
  let index = schedule.series_index ?? 0;
  if (index < 1 && schedule.series_start) {
    index = daysBetween(schedule.series_start, schedule.schedule_date) + 1;
  }
  if (index < 1) index = 1;
  if (index > length) index = length;
  return { index, length };
}

export function seriesLabel(
  schedule: Pick<Schedule, "series_id" | "series_index" | "series_length" | "series_start" | "schedule_date">
): string | null {
  const position = seriesPosition(schedule);
  if (!position) return null;
  if (position.index === 1) return `連続 ${position.index}/${position.length}日目・始まり`;
  if (position.index === position.length) return `連続 ${position.index}/${position.length}日目・終わり`;
  return `連続 ${position.index}/${position.length}日目・続き`;
}

/** 同じ複数日予定を、日をまたいでも同じ印で見分けられるようにする */
export function seriesAccent(seriesId: string | null | undefined): string | null {
  if (!seriesId) return null;
  const palette = ["#7c6a9a", "#a08b6a", "#b08978", "#6d8aa8"];
  let hash = 0;
  for (let index = 0; index < seriesId.length; index++) {
    hash = (hash * 31 + seriesId.charCodeAt(index)) >>> 0;
  }
  return palette[hash % palette.length];
}
