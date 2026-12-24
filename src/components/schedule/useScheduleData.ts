"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useScheduleDisplay } from "@/components/schedule/schedule-display";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { fetchScheduleMembers, fetchSchedulesInRange } from "@/lib/supabase/schedules";
import {
  peekScheduleMembers,
  peekSchedulesInRange,
  putScheduleMembers,
  putSchedulesInRange,
  upsertScheduleInMemoryCache,
  removeScheduleFromMemoryCache,
} from "@/lib/schedule/schedule-memory-cache";
import type { Schedule, ScheduleMember } from "@/lib/types/schedule";

export type ScheduleReloadOptions = {
  /** true = 読み込み表示を出さず、キャッシュを残したまま更新 */
  silent?: boolean;
};

/** 社員マスタと、期間内の予定をまとめて読み込む（メモリキャッシュ優先・裏側で最新確認） */
export function useScheduleData(fromDate: string, toDate: string) {
  const [members, setMembers] = useState<ScheduleMember[]>(() => peekScheduleMembers() ?? []);
  const [schedules, setSchedules] = useState<Schedule[]>(
    () => peekSchedulesInRange(fromDate, toDate)?.schedules ?? []
  );
  const [loading, setLoading] = useState(
    () => !peekSchedulesInRange(fromDate, toDate) || !peekScheduleMembers()
  );
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [cacheFetchedAt, setCacheFetchedAt] = useState<number | null>(
    () => peekSchedulesInRange(fromDate, toDate)?.fetchedAt ?? null
  );
  const requestIdRef = useRef(0);
  const { markUpdated, setConnection } = useScheduleDisplay();

  const reload = useCallback(
    async (options?: ScheduleReloadOptions) => {
      if (!isSupabaseConfigured()) {
        setError("Supabase の接続設定がありません（.env.local を確認してください）。");
        setLoading(false);
        return;
      }

      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      const requestStartedAt = Date.now();
      const silent = Boolean(options?.silent);
      const cached = peekSchedulesInRange(fromDate, toDate);
      const hasLocal = Boolean(cached && cached.schedules.length >= 0 && cached);

      if (!silent && !cached) {
        setLoading(true);
      }

      try {
        const [loadedMembers, loadedSchedules] = await Promise.all([
          fetchScheduleMembers({ allowCache: true }),
          fetchSchedulesInRange(fromDate, toDate),
        ]);
        if (requestId !== requestIdRef.current) {
          return;
        }

        putScheduleMembers(loadedMembers);
        const stored = putSchedulesInRange(fromDate, toDate, loadedSchedules, requestStartedAt);
        if (!stored) {
          return;
        }

        setMembers((current) => (sameMemberList(current, loadedMembers) ? current : loadedMembers));
        setSchedules((current) =>
          sameScheduleList(current, stored.schedules) ? current : stored.schedules
        );
        setCacheFetchedAt(stored.fetchedAt);
        setError(null);
        setStale(false);
        setConnection("online");
        markUpdated();
      } catch (err) {
        if (requestId !== requestIdRef.current) {
          return;
        }
        const message = err instanceof Error ? err.message : "読み込みに失敗しました。";
        if (hasLocal || peekSchedulesInRange(fromDate, toDate)) {
          setStale(true);
          setError(null);
          setConnection(
            typeof navigator !== "undefined" && navigator.onLine === false
              ? "offline"
              : "reconnecting"
          );
        } else {
          setError(message);
          setStale(false);
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [fromDate, markUpdated, setConnection, toDate]
  );

  useEffect(() => {
    const snap = peekSchedulesInRange(fromDate, toDate);
    const mem = peekScheduleMembers();
    if (mem) {
      setMembers((current) => (sameMemberList(current, mem) ? current : mem));
    }
    if (snap) {
      setSchedules((current) =>
        sameScheduleList(current, snap.schedules) ? current : snap.schedules
      );
      setCacheFetchedAt(snap.fetchedAt);
      setLoading(false);
      void reload({ silent: true });
      return;
    }
    setSchedules([]);
    setCacheFetchedAt(null);
    setLoading(true);
    void reload({ silent: false });
  }, [fromDate, toDate, reload]);

  const acceptLocalSchedule = useCallback(
    (schedule: Schedule) => {
      upsertScheduleInMemoryCache(schedule);
      setSchedules((current) => {
        const index = current.findIndex((row) => row.id === schedule.id);
        const inRange =
          schedule.schedule_date >= fromDate && schedule.schedule_date <= toDate;
        if (!inRange) {
          if (index < 0) return current;
          const next = current.slice();
          next.splice(index, 1);
          return next;
        }
        if (index >= 0) {
          const next = current.slice();
          next[index] = schedule;
          return sameScheduleList(current, next) ? current : next;
        }
        return [...current, schedule];
      });
      setCacheFetchedAt(Date.now());
      setStale(false);
      markUpdated();
    },
    [fromDate, markUpdated, toDate]
  );

  const removeLocalSchedule = useCallback(
    (scheduleId: string) => {
      removeScheduleFromMemoryCache(scheduleId);
      setSchedules((current) => {
        const next = current.filter((row) => row.id !== scheduleId);
        return next.length === current.length ? current : next;
      });
      setCacheFetchedAt(Date.now());
      markUpdated();
    },
    [markUpdated]
  );

  const memberById = useMemo(
    () => new Map(members.map((member) => [member.id, member])),
    [members]
  );

  return {
    members,
    memberById,
    schedules,
    loading,
    error,
    stale,
    cacheFetchedAt,
    reload,
    acceptLocalSchedule,
    removeLocalSchedule,
  };
}

function sameMemberList(a: ScheduleMember[], b: ScheduleMember[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.display_order !== right.display_order ||
      left.is_active !== right.is_active
    ) {
      return false;
    }
  }
  return true;
}

function sameScheduleList(a: Schedule[], b: Schedule[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.id !== right.id ||
      left.updated_at !== right.updated_at ||
      left.returned_at !== right.returned_at ||
      left.is_factory_work !== right.is_factory_work ||
      left.member_ids.length !== right.member_ids.length ||
      left.member_ids.some((id, index) => id !== right.member_ids[index]) ||
      left.site_name !== right.site_name ||
      left.customer_name !== right.customer_name ||
      left.red_note !== right.red_note ||
      left.is_tentative !== right.is_tentative ||
      left.is_remaining !== right.is_remaining ||
      left.sales_completed !== right.sales_completed ||
      left.sales_none !== right.sales_none ||
      left.schedule_changed !== right.schedule_changed ||
      left.schedule_changed_reason !== right.schedule_changed_reason ||
      left.visit_kind !== right.visit_kind ||
      left.case_owner !== right.case_owner
    ) {
      return false;
    }
  }
  return true;
}
