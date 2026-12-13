import type { Schedule } from "@/lib/types/schedule";
import { compareSchedulesForDisplay } from "@/lib/utils/schedule";

export type MonthLaneCell = {
  schedule: Schedule;
  /** この月内での縦つながり位置 */
  span: "solo" | "start" | "mid" | "end";
  /** 会社名・ハンコを出すか（原則は案件の初日） */
  showHeader: boolean;
  lane: number;
};

export type MonthLaneDay = {
  date: string;
  /** レーン番号 → セル。空きレーンは undefined */
  cells: (MonthLaneCell | undefined)[];
};

/**
 * 月間予定の列を決める。
 * 同一 series_id の複数日予定は同じレーンに置き、重なる案件は隣の列へずらす。
 * 休日を挟んでもレーンは確保したまま（休日行にはチケットを置かない）。
 * 縦のつながり（span / bridge）は、隣の暦日に同じ series があるときだけ続ける。
 */
export function buildMonthLaneDays(
  dates: string[],
  schedulesByDate: Map<string, Schedule[]>
): { days: MonthLaneDay[]; laneCount: number } {
  if (dates.length === 0) return { days: [], laneCount: 1 };

  const dateIndex = new Map(dates.map((date, index) => [date, index]));
  type SeriesBlock = {
    key: string;
    start: number;
    end: number;
    byDate: Map<string, Schedule>;
  };

  const seriesBlocks = new Map<string, SeriesBlock>();
  const singles: { date: string; schedule: Schedule }[] = [];

  for (const date of dates) {
    const list = [...(schedulesByDate.get(date) ?? [])].sort(compareSchedulesForDisplay);
    for (const schedule of list) {
      const multi = Boolean(schedule.series_id && (schedule.series_length ?? 1) > 1);
      if (!multi || !schedule.series_id) {
        singles.push({ date, schedule });
        continue;
      }
      const key = schedule.series_id;
      const existing = seriesBlocks.get(key);
      const index = dateIndex.get(date) ?? 0;
      if (existing) {
        existing.start = Math.min(existing.start, index);
        existing.end = Math.max(existing.end, index);
        existing.byDate.set(date, schedule);
      } else {
        seriesBlocks.set(key, {
          key,
          start: index,
          end: index,
          byDate: new Map([[date, schedule]]),
        });
      }
    }
  }

  const blocks = [...seriesBlocks.values()].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return a.end - b.end;
    return a.key.localeCompare(b.key);
  });

  const laneBySeries = new Map<string, number>();
  const occupied: number[][] = dates.map(() => []);

  const findLane = (start: number, end: number): number => {
    let lane = 0;
    for (;;) {
      let free = true;
      for (let day = start; day <= end; day++) {
        if (occupied[day]?.includes(lane)) {
          free = false;
          break;
        }
      }
      if (free) return lane;
      lane += 1;
    }
  };

  for (const block of blocks) {
    const lane = findLane(block.start, block.end);
    laneBySeries.set(block.key, lane);
    for (let day = block.start; day <= block.end; day++) {
      occupied[day]?.push(lane);
    }
  }

  const singleLaneById = new Map<string, number>();
  for (const item of singles) {
    const day = dateIndex.get(item.date);
    if (day === undefined) continue;
    const lane = findLane(day, day);
    singleLaneById.set(item.schedule.id, lane);
    occupied[day]?.push(lane);
  }

  let laneCount = 1;
  for (const lanes of occupied) {
    for (const lane of lanes) laneCount = Math.max(laneCount, lane + 1);
  }

  const days: MonthLaneDay[] = dates.map((date, dayIndex) => {
    const cells: (MonthLaneCell | undefined)[] = Array.from({ length: laneCount });
    const list = schedulesByDate.get(date) ?? [];
    for (const schedule of list) {
      const multi = Boolean(schedule.series_id && (schedule.series_length ?? 1) > 1);
      if (multi && schedule.series_id) {
        const block = seriesBlocks.get(schedule.series_id);
        const lane = laneBySeries.get(schedule.series_id);
        if (!block || lane === undefined) continue;
        const prevDate = dayIndex > 0 ? dates[dayIndex - 1] : null;
        const nextDate = dayIndex < dates.length - 1 ? dates[dayIndex + 1] : null;
        const hasPrev = Boolean(prevDate && block.byDate.has(prevDate));
        const hasNext = Boolean(nextDate && block.byDate.has(nextDate));
        const span =
          !hasPrev && !hasNext ? "solo" : !hasPrev ? "start" : !hasNext ? "end" : "mid";
        // 案件の最初の表示日（この月で最初にチケットがある日）だけ会社名・ハンコ
        const showHeader = dayIndex === block.start;
        cells[lane] = { schedule, span, showHeader, lane };
      } else {
        const lane = singleLaneById.get(schedule.id);
        if (lane === undefined) continue;
        cells[lane] = { schedule, span: "solo", showHeader: true, lane };
      }
    }
    return { date, cells };
  });

  return { days, laneCount };
}
