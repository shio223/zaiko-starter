import type { Schedule } from "@/lib/types/schedule";
import {
  assignmentsFromUnits,
  buildMonthLaneDays,
  monthLaneUnitKey,
  type MonthLaneAssignment,
  type MonthLaneUnit,
} from "@/lib/schedule/month-lanes";

export const MONTH_LANE_CONFLICT =
  "他の端末で予定の並びが更新されました。最新の並びを確認してください。";

export const MONTH_LANE_BLOCKED =
  "この位置には置けません。連続工事は途中で分けず、他の予定と重ならない列へ移してください。";

export const MONTH_LANE_SCHEDULE_CHANGED =
  "他の端末で予定が更新されました。最新の予定を確認してから並び替えてください。";

/** 表示中の予定が、並び替え開始時と同じかを見る。 */
export function monthScheduleStamp(
  schedules: { id: string; updated_at: string; schedule_date: string; series_id: string | null }[]
): string {
  return schedules
    .map((schedule) => `${schedule.id}:${schedule.updated_at}:${schedule.schedule_date}:${schedule.series_id ?? ""}`)
    .sort()
    .join("|");
}

function assignmentKey(row: MonthLaneAssignment): string {
  return row.series_id ? `series:${row.series_id}` : `schedule:${row.schedule_id ?? ""}`;
}

/** 他月に保存済みの列を残したまま、今回動かした列だけを上書きする。 */
export function mergeMonthLaneAssignments(
  current: MonthLaneAssignment[],
  planned: MonthLaneAssignment[]
): MonthLaneAssignment[] {
  const merged = new Map<string, MonthLaneAssignment>();
  for (const row of current) merged.set(assignmentKey(row), row);
  for (const row of planned) merged.set(assignmentKey(row), row);
  return [...merged.values()];
}

/**
 * 他月の表示が、今回の並び替えで崩れていないかを見る。
 * 動かしていない予定は今の列に残し、連続工事は指定列のまま置ける必要がある。
 * 休日を挟む区間も同じ列として扱う。
 */
export function monthLaneMoveDisplaces(
  dates: string[],
  schedulesByDate: Map<string, Schedule[]>,
  current: MonthLaneAssignment[],
  merged: MonthLaneAssignment[]
): boolean {
  const before = buildMonthLaneDays(dates, schedulesByDate, current);
  const after = buildMonthLaneDays(dates, schedulesByDate, merged);
  const mergedLane = new Map<string, number>();
  for (const row of merged) {
    mergedLane.set(assignmentKey(row), row.lane);
  }
  const afterLane = new Map(after.units.map((unit) => [unit.key, unit.lane]));
  for (const unit of before.units) {
    const desired = mergedLane.get(unit.key) ?? unit.lane;
    if (afterLane.get(unit.key) !== desired) return true;
  }
  return false;
}

function spansOverlap(a: MonthLaneUnit, b: MonthLaneUnit): boolean {
  return a.start <= b.end && b.start <= a.end;
}

function laneTaken(
  units: MonthLaneUnit[],
  unit: MonthLaneUnit,
  lane: number,
  ignore: Set<string>
): boolean {
  return units.some(
    (other) =>
      other.key !== unit.key &&
      !ignore.has(other.key) &&
      other.lane === lane &&
      spansOverlap(unit, other)
  );
}

/**
 * 同じ日の左右移動。連続工事は全体を同じ列へ移す。
 * 移動先が1件だけなら、その相手が元の列へ入れるときに入れ替える。
 * 保存前に、表示中の月の列をすべて確定して、他のチケットが勝手に詰まらないようにする。
 */
export function planMonthLaneMove(input: {
  dates: string[];
  schedulesByDate: Map<string, Schedule[]>;
  assignments: MonthLaneAssignment[];
  scheduleId: string;
  targetLane: number;
}):
  | { ok: true; assignments: MonthLaneAssignment[]; changed: boolean }
  | { ok: false; error: string } {
  if (!Number.isInteger(input.targetLane) || input.targetLane < 0 || input.targetLane >= 80) {
    return { ok: false, error: MONTH_LANE_BLOCKED };
  }

  const built = buildMonthLaneDays(input.dates, input.schedulesByDate, input.assignments);
  let moved: MonthLaneUnit | null = null;
  for (const day of built.days) {
    for (const cell of day.cells) {
      if (cell?.schedule.id === input.scheduleId) {
        const key = monthLaneUnitKey(cell.schedule);
        moved = built.units.find((unit) => unit.key === key) ?? null;
      }
    }
  }
  if (!moved) return { ok: false, error: "移動する予定が見つかりません。" };
  if (moved.lane === input.targetLane) {
    return { ok: true, assignments: assignmentsFromUnits(built.units), changed: false };
  }

  const nextUnits = built.units.map((unit) => ({ ...unit }));
  const moving = nextUnits.find((unit) => unit.key === moved?.key);
  if (!moving) return { ok: false, error: "移動する予定が見つかりません。" };

  const occupants = nextUnits.filter(
    (unit) =>
      unit.key !== moving.key && unit.lane === input.targetLane && spansOverlap(unit, moving)
  );

  if (occupants.length === 0) {
    moving.lane = input.targetLane;
  } else if (occupants.length === 1) {
    const other = occupants[0];
    const ignore = new Set([moving.key, other.key]);
    if (laneTaken(nextUnits, other, moving.lane, ignore) || laneTaken(nextUnits, moving, input.targetLane, ignore)) {
      return { ok: false, error: MONTH_LANE_BLOCKED };
    }
    const fromLane = moving.lane;
    moving.lane = input.targetLane;
    other.lane = fromLane;
  } else {
    return { ok: false, error: MONTH_LANE_BLOCKED };
  }

  if (laneTaken(nextUnits, moving, moving.lane, new Set([moving.key]))) {
    return { ok: false, error: MONTH_LANE_BLOCKED };
  }

  return { ok: true, assignments: assignmentsFromUnits(nextUnits), changed: true };
}
