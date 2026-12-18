"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchDayInfoInRange } from "@/lib/supabase/schedule-day-info";
import {
  peekDayInfoInRange,
  putDayInfoInRange,
} from "@/lib/schedule/schedule-memory-cache";
import type { FixedOffException, FixedOffRule } from "@/lib/schedule/fixed-off";
import type { DayOffRequest, ScheduleDayNote } from "@/lib/types/schedule";

/**
 * 期間内の休み希望と日付ごとの備考を読み込む。
 * キャッシュがあれば先に表示し、裏側で最新を確認する。
 */
export function useScheduleDayInfo(fromDate: string, toDate: string) {
  const initial = peekDayInfoInRange(fromDate, toDate);
  const [dayOffRequests, setDayOffRequests] = useState<DayOffRequest[]>(
    () => initial?.dayOffRequests ?? []
  );
  const [dayNotes, setDayNotes] = useState<ScheduleDayNote[]>(() => initial?.dayNotes ?? []);
  const [supported, setSupported] = useState(() => initial?.supported ?? true);
  const [fixedOffs, setFixedOffs] = useState<FixedOffRule[]>(() => initial?.fixedOffs ?? []);
  const [fixedOffExceptions, setFixedOffExceptions] = useState<FixedOffException[]>(
    () => initial?.fixedOffExceptions ?? []
  );
  const [fixedOffSupported, setFixedOffSupported] = useState(
    () => initial?.fixedOffSupported ?? true
  );
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const reload = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    const requestStartedAt = Date.now();
    try {
      const result = await fetchDayInfoInRange(fromDate, toDate);
      if (requestId !== requestRef.current) {
        return;
      }
      const stored = putDayInfoInRange(
        fromDate,
        toDate,
        result.dayOffRequests,
        result.dayNotes,
        result.supported,
        requestStartedAt,
        result.fixedOffs,
        result.fixedOffExceptions,
        result.fixedOffSupported
      );
      if (!stored) {
        return;
      }
      setDayOffRequests((current) =>
        sameDayOffList(current, stored.dayOffRequests) ? current : stored.dayOffRequests
      );
      setDayNotes((current) =>
        sameDayNoteList(current, stored.dayNotes) ? current : stored.dayNotes
      );
      setSupported(stored.supported);
      setFixedOffs((current) =>
        sameFixedOffList(current, stored.fixedOffs) ? current : stored.fixedOffs
      );
      setFixedOffExceptions((current) =>
        sameFixedExceptionList(current, stored.fixedOffExceptions)
          ? current
          : stored.fixedOffExceptions
      );
      setFixedOffSupported(stored.fixedOffSupported);
      setError(null);
    } catch (err) {
      if (requestId === requestRef.current) {
        // キャッシュがあるときはエラーで空にしない
        if (!peekDayInfoInRange(fromDate, toDate)) {
          setError(err instanceof Error ? err.message : "休み希望・備考を読み込めませんでした。");
        }
      }
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    const snap = peekDayInfoInRange(fromDate, toDate);
    if (snap) {
      setDayOffRequests((current) =>
        sameDayOffList(current, snap.dayOffRequests) ? current : snap.dayOffRequests
      );
      setDayNotes((current) =>
        sameDayNoteList(current, snap.dayNotes) ? current : snap.dayNotes
      );
      setSupported(snap.supported);
      setFixedOffs((current) =>
        sameFixedOffList(current, snap.fixedOffs ?? []) ? current : (snap.fixedOffs ?? [])
      );
      setFixedOffExceptions((current) =>
        sameFixedExceptionList(current, snap.fixedOffExceptions ?? [])
          ? current
          : (snap.fixedOffExceptions ?? [])
      );
      setFixedOffSupported(snap.fixedOffSupported ?? true);
    }
    void reload();
  }, [fromDate, toDate, reload]);

  const dayOffByDate = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const request of dayOffRequests) {
      const list = map.get(request.request_date);
      if (list) {
        list.push(request.member_id);
      } else {
        map.set(request.request_date, [request.member_id]);
      }
    }
    return map;
  }, [dayOffRequests]);

  const dayOffPeriodByDate = useMemo(() => {
    const map = new Map<string, Record<string, string>>();
    for (const request of dayOffRequests) {
      const current = map.get(request.request_date) ?? {};
      current[request.member_id] =
        request.period === "am" || request.period === "pm" ? request.period : "all_day";
      map.set(request.request_date, current);
    }
    return map;
  }, [dayOffRequests]);

  const noteByDate = useMemo(
    () => new Map(dayNotes.map((note) => [note.note_date, note.note])),
    [dayNotes]
  );

  return {
    dayOffByDate,
    dayOffPeriodByDate,
    noteByDate,
    fixedOffs,
    fixedOffExceptions,
    fixedOffSupported,
    supported,
    error,
    reload,
  };
}

function sameDayOffList(a: DayOffRequest[], b: DayOffRequest[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.member_id !== right.member_id ||
      left.request_date !== right.request_date ||
      left.period !== right.period
    ) {
      return false;
    }
  }
  return true;
}

function sameFixedOffList(a: FixedOffRule[], b: FixedOffRule[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.member_id !== right.member_id ||
      left.effective_from !== right.effective_from ||
      left.off_weekdays.join(",") !== right.off_weekdays.join(",")
    ) {
      return false;
    }
  }
  return true;
}

function sameFixedExceptionList(a: FixedOffException[], b: FixedOffException[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.member_id !== b[i]!.member_id || a[i]!.work_date !== b[i]!.work_date) return false;
  }
  return true;
}

function sameDayNoteList(a: ScheduleDayNote[], b: ScheduleDayNote[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.note_date !== right.note_date || left.note !== right.note) {
      return false;
    }
  }
  return true;
}
