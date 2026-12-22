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

export type MonthLaneAssignment = {
  schedule_id: string | null;
  series_id: string | null;
  lane: number;
};

export type MonthLaneUnit = {
  key: string;
  scheduleId: string | null;
  seriesId: string | null;
  /** チケットがある日。連続工事は休日を挟んでも開始から終了まで列を確保する */
  start: number;
  end: number;
  lane: number;
};

export function monthLaneUnitKey(schedule: Pick<Schedule, "id" | "series_id" | "series_length">): string {
  if (schedule.series_id && (schedule.series_length ?? 1) > 1) {
    return `series:${schedule.series_id}`;
  }
  return `schedule:${schedule.id}`;
}

function storedLaneMap(assignments: MonthLaneAssignment[] | undefined): {
  bySchedule: Map<string, number>;
  bySeries: Map<string, number>;
} {
  const bySchedule = new Map<string, number>();
  const bySeries = new Map<string, number>();
  for (const row of assignments ?? []) {
    if (!Number.isInteger(row.lane) || row.lane < 0) continue;
    if (row.series_id) bySeries.set(row.series_id, row.lane);
    else if (row.schedule_id) bySchedule.set(row.schedule_id, row.lane);
  }
  return { bySchedule, bySeries };
}

/**
 * 月間予定の列を決める。
 * 保存済みの列があればそれを優先し、無い予定だけ従来どおり空いている列へ置く。
 * 同一 series_id の複数日予定は同じレーンに置き、重なる案件は隣の列へずらす。
 * 休日を挟んでもレーンは確保したまま（休日行にはチケットを置かない）。
 * 縦のつながり（span / bridge）は、隣の暦日に同じ series があるときだけ続ける。
 */
export function buildMonthLaneDays(
  dates: string[],
  schedulesByDate: Map<string, Schedule[]>,
  assignments?: MonthLaneAssignment[]
): { days: MonthLaneDay[]; laneCount: number; units: MonthLaneUnit[] } {
  if (dates.length === 0) return { days: [], laneCount: 1, units: [] };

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

  const stored = storedLaneMap(assignments);
  const occupied: number[][] = dates.map(() => []);

  const laneFree = (start: number, end: number, lane: number): boolean => {
    for (let day = start; day <= end; day++) {
      if (occupied[day]?.includes(lane)) return false;
    }
    return true;
  };

  const findLane = (start: number, end: number): number => {
    let lane = 0;
    for (;;) {
      if (laneFree(start, end, lane)) return lane;
      lane += 1;
    }
  };

  const occupy = (start: number, end: number, lane: number) => {
    for (let day = start; day <= end; day++) {
      occupied[day]?.push(lane);
    }
  };

  const laneBySeries = new Map<string, number>();
  const pendingBlocks: SeriesBlock[] = [];
  for (const block of blocks) {
    const preferred = stored.bySeries.get(block.key);
    if (preferred !== undefined && laneFree(block.start, block.end, preferred)) {
      laneBySeries.set(block.key, preferred);
      occupy(block.start, block.end, preferred);
    } else {
      pendingBlocks.push(block);
    }
  }
  for (const block of pendingBlocks) {
    const lane = findLane(block.start, block.end);
    laneBySeries.set(block.key, lane);
    occupy(block.start, block.end, lane);
  }

  const singleLaneById = new Map<string, number>();
  const pendingSingles: { date: string; schedule: Schedule }[] = [];
  for (const item of singles) {
    const day = dateIndex.get(item.date);
    if (day === undefined) continue;
    const preferred = stored.bySchedule.get(item.schedule.id);
    if (preferred !== undefined && laneFree(day, day, preferred)) {
      singleLaneById.set(item.schedule.id, preferred);
      occupy(day, day, preferred);
    } else {
      pendingSingles.push(item);
    }
  }
  for (const item of pendingSingles) {
    const day = dateIndex.get(item.date);
    if (day === undefined) continue;
    const lane = findLane(day, day);
    singleLaneById.set(item.schedule.id, lane);
    occupy(day, day, lane);
  }

  let laneCount = 1;
  for (const lanes of occupied) {
    for (const lane of lanes) laneCount = Math.max(laneCount, lane + 1);
  }

  const units: MonthLaneUnit[] = [];
  for (const block of blocks) {
    const lane = laneBySeries.get(block.key);
    if (lane === undefined) continue;
    units.push({
      key: `series:${block.key}`,
      scheduleId: null,
      seriesId: block.key,
      start: block.start,
      end: block.end,
      lane,
    });
  }
  for (const item of singles) {
    const day = dateIndex.get(item.date);
    const lane = singleLaneById.get(item.schedule.id);
    if (day === undefined || lane === undefined) continue;
    units.push({
      key: `schedule:${item.schedule.id}`,
      scheduleId: item.schedule.id,
      seriesId: null,
      start: day,
      end: day,
      lane,
    });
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

  return { days, laneCount, units };
}

export function assignmentsFromUnits(units: MonthLaneUnit[]): MonthLaneAssignment[] {
  return units.map((unit) => ({
    schedule_id: unit.scheduleId,
    series_id: unit.seriesId,
    lane: unit.lane,
  }));
}
