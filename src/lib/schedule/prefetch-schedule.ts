/**
 * ロック解除後・トップ表示中に今日の予定を先読みする（認証トークン公開後のみ有効）。
 */
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { fetchScheduleMembers, fetchSchedulesInRange } from "@/lib/supabase/schedules";
import { fetchDayInfoInRange } from "@/lib/supabase/schedule-day-info";
import {
  putDayInfoInRange,
  putScheduleMembers,
  putSchedulesInRange,
} from "@/lib/schedule/schedule-memory-cache";
import { datesOfMonth, monthKeyOf, todayDateKey } from "@/lib/utils/schedule-date";

let inflight: Promise<void> | null = null;

export function prefetchTodaySchedule(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    if (!isSupabaseConfigured()) return;
    const today = todayDateKey();
    const monthDates = datesOfMonth(monthKeyOf(today));
    const monthFrom = monthDates[0]!;
    const monthTo = monthDates[monthDates.length - 1]!;
    const started = Date.now();
    try {
      const [members, todaySchedules, monthSchedules, todayInfo, monthInfo] = await Promise.all([
        fetchScheduleMembers({ allowCache: true }),
        fetchSchedulesInRange(today, today),
        fetchSchedulesInRange(monthFrom, monthTo),
        fetchDayInfoInRange(today, today),
        fetchDayInfoInRange(monthFrom, monthTo),
      ]);
      putScheduleMembers(members);
      putSchedulesInRange(today, today, todaySchedules, started);
      putSchedulesInRange(monthFrom, monthTo, monthSchedules, started);
      putDayInfoInRange(
        today,
        today,
        todayInfo.dayOffRequests,
        todayInfo.dayNotes,
        todayInfo.supported,
        started,
        todayInfo.fixedOffs,
        todayInfo.fixedOffExceptions,
        todayInfo.fixedOffSupported
      );
      putDayInfoInRange(
        monthFrom,
        monthTo,
        monthInfo.dayOffRequests,
        monthInfo.dayNotes,
        monthInfo.supported,
        started,
        monthInfo.fixedOffs,
        monthInfo.fixedOffExceptions,
        monthInfo.fixedOffSupported
      );
    } catch {
      // 先読み失敗は画面側の通常取得に任せる
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}
