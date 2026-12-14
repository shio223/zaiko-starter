"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchDayInfoInRange } from "@/lib/supabase/schedule-day-info";
import type { DayOffRequest, ScheduleDayNote } from "@/lib/types/schedule";

/**
 * 期間内の休み希望と日付ごとの備考を読み込む。
 * 読み込み中も前の内容を表示し続ける（画面がちらつかない）。024 が未適用なら supported = false。
 */
export function useScheduleDayInfo(fromDate: string, toDate: string) {
  const [dayOffRequests, setDayOffRequests] = useState<DayOffRequest[]>([]);
  const [dayNotes, setDayNotes] = useState<ScheduleDayNote[]>([]);
  const [supported, setSupported] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const reload = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    try {
      const result = await fetchDayInfoInRange(fromDate, toDate);
      if (requestId !== requestRef.current) {
        return;
      }
      setDayOffRequests((current) =>
        sameDayOffList(current, result.dayOffRequests) ? current : result.dayOffRequests
      );
      setDayNotes((current) =>
        sameDayNoteList(current, result.dayNotes) ? current : result.dayNotes
      );
      setSupported(result.supported);
      setError(null);
    } catch (err) {
      if (requestId === requestRef.current) {
        setError(err instanceof Error ? err.message : "休み希望・備考を読み込めませんでした。");
      }
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** 日付 → その日の休み希望者の社員ID */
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

  /** 日付 → 社員ID → 休み希望の時間帯 */
  const dayOffPeriodByDate = useMemo(() => {
    const map = new Map<string, Record<string, string>>();
    for (const request of dayOffRequests) {
      const current = map.get(request.request_date) ?? {};
      current[request.member_id] = request.period === "am" || request.period === "pm" ? request.period : "all_day";
      map.set(request.request_date, current);
    }
    return map;
  }, [dayOffRequests]);

  const noteByDate = useMemo(
    () => new Map(dayNotes.map((note) => [note.note_date, note.note])),
    [dayNotes]
  );

  return { dayOffByDate, dayOffPeriodByDate, noteByDate, supported, error, reload };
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
