/**
 * スケジュール画面用のメモリキャッシュ（端末への永続保存はしない）。
 * ロック・ログアウト・端末解除時に必ず破棄する。
 */
import type { FixedOffException, FixedOffRule } from "@/lib/schedule/fixed-off";
import type { DayOffRequest, Schedule, ScheduleDayNote, ScheduleMember } from "@/lib/types/schedule";

export type ScheduleRangeSnapshot = {
  fromDate: string;
  toDate: string;
  schedules: Schedule[];
  fetchedAt: number;
  /** 取得開始時刻。古い応答で新しいキャッシュを上書きしないために使う */
  requestStartedAt: number;
};

export type DayInfoSnapshot = {
  fromDate: string;
  toDate: string;
  dayOffRequests: DayOffRequest[];
  dayNotes: ScheduleDayNote[];
  supported: boolean;
  fixedOffs: FixedOffRule[];
  fixedOffExceptions: FixedOffException[];
  fixedOffSupported: boolean;
  fetchedAt: number;
  requestStartedAt: number;
};

function rangeKey(fromDate: string, toDate: string): string {
  return `${fromDate}:${toDate}`;
}

let membersSnapshot: { data: ScheduleMember[]; fetchedAt: number } | null = null;
const scheduleByRange = new Map<string, ScheduleRangeSnapshot>();
const dayInfoByRange = new Map<string, DayInfoSnapshot>();

/** ロック解除・ログアウト・端末解除時に呼ぶ */
export function clearScheduleMemoryCache(): void {
  membersSnapshot = null;
  scheduleByRange.clear();
  dayInfoByRange.clear();
}

export function peekScheduleMembers(): ScheduleMember[] | null {
  return membersSnapshot?.data ?? null;
}

export function putScheduleMembers(data: ScheduleMember[]): void {
  membersSnapshot = { data, fetchedAt: Date.now() };
}

export function peekSchedulesInRange(fromDate: string, toDate: string): ScheduleRangeSnapshot | null {
  return scheduleByRange.get(rangeKey(fromDate, toDate)) ?? null;
}

/**
 * 予定一覧をキャッシュへ入れる。
 * requestStartedAt が既存より古い応答は捨てる（日付切替のレース対策）。
 */
export function putSchedulesInRange(
  fromDate: string,
  toDate: string,
  schedules: Schedule[],
  requestStartedAt: number
): ScheduleRangeSnapshot | null {
  const key = rangeKey(fromDate, toDate);
  const current = scheduleByRange.get(key);
  if (current && requestStartedAt < current.requestStartedAt) {
    return null;
  }
  const next: ScheduleRangeSnapshot = {
    fromDate,
    toDate,
    schedules,
    fetchedAt: Date.now(),
    requestStartedAt,
  };
  scheduleByRange.set(key, next);
  return next;
}

/** 1件の追加・更新を全レンジキャッシュへ反映（画面遷移直後の即時表示用） */
export function upsertScheduleInMemoryCache(schedule: Schedule): void {
  for (const [key, snap] of scheduleByRange) {
    const inRange = schedule.schedule_date >= snap.fromDate && schedule.schedule_date <= snap.toDate;
    const index = snap.schedules.findIndex((row) => row.id === schedule.id);
    if (!inRange) {
      if (index >= 0) {
        const next = snap.schedules.slice();
        next.splice(index, 1);
        scheduleByRange.set(key, {
          ...snap,
          schedules: next,
          fetchedAt: Date.now(),
          requestStartedAt: Math.max(snap.requestStartedAt, Date.now()),
        });
      }
      continue;
    }
    const next = snap.schedules.slice();
    if (index >= 0) {
      next[index] = schedule;
    } else {
      next.push(schedule);
    }
    scheduleByRange.set(key, {
      ...snap,
      schedules: next,
      fetchedAt: Date.now(),
      requestStartedAt: Math.max(snap.requestStartedAt, Date.now()),
    });
  }
}

export function removeScheduleFromMemoryCache(scheduleId: string): void {
  for (const [key, snap] of scheduleByRange) {
    const index = snap.schedules.findIndex((row) => row.id === scheduleId);
    if (index < 0) continue;
    const next = snap.schedules.slice();
    next.splice(index, 1);
    scheduleByRange.set(key, {
      ...snap,
      schedules: next,
      fetchedAt: Date.now(),
      requestStartedAt: Math.max(snap.requestStartedAt, Date.now()),
    });
  }
}

export function peekDayInfoInRange(fromDate: string, toDate: string): DayInfoSnapshot | null {
  return dayInfoByRange.get(rangeKey(fromDate, toDate)) ?? null;
}

export function putDayInfoInRange(
  fromDate: string,
  toDate: string,
  dayOffRequests: DayOffRequest[],
  dayNotes: ScheduleDayNote[],
  supported: boolean,
  requestStartedAt: number,
  fixedOffs: FixedOffRule[] = [],
  fixedOffExceptions: FixedOffException[] = [],
  fixedOffSupported = true
): DayInfoSnapshot | null {
  const key = rangeKey(fromDate, toDate);
  const current = dayInfoByRange.get(key);
  if (current && requestStartedAt < current.requestStartedAt) {
    return null;
  }
  const next: DayInfoSnapshot = {
    fromDate,
    toDate,
    dayOffRequests,
    dayNotes,
    supported,
    fixedOffs,
    fixedOffExceptions,
    fixedOffSupported,
    fetchedAt: Date.now(),
    requestStartedAt,
  };
  dayInfoByRange.set(key, next);
  return next;
}
