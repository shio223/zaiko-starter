"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { fetchScheduleMembers, fetchSchedulesInRange } from "@/lib/supabase/schedules";
import type { Schedule, ScheduleMember } from "@/lib/types/schedule";

/** 社員マスタと、期間内の予定をまとめて読み込む */
export function useScheduleData(fromDate: string, toDate: string) {
  const [members, setMembers] = useState<ScheduleMember[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const reload = useCallback(async (options?: { silent?: boolean }) => {
    if (!isSupabaseConfigured()) {
      setError("Supabase の接続設定がありません（.env.local を確認してください）。");
      setLoading(false);
      return;
    }

    // 月を素早く切り替えたとき、古い応答で上書きしない
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    if (!options?.silent) {
      setLoading(true);
    }

    try {
      const [loadedMembers, loadedSchedules] = await Promise.all([
        fetchScheduleMembers(),
        fetchSchedulesInRange(fromDate, toDate),
      ]);
      if (requestId !== requestIdRef.current) {
        return;
      }
      setMembers((current) =>
        JSON.stringify(current) === JSON.stringify(loadedMembers) ? current : loadedMembers
      );
      setSchedules((current) =>
        JSON.stringify(current) === JSON.stringify(loadedSchedules) ? current : loadedSchedules
      );
      setError(null);
    } catch (err) {
      if (requestId !== requestIdRef.current) {
        return;
      }
      setError(err instanceof Error ? err.message : "読み込みに失敗しました。");
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const memberById = useMemo(
    () => new Map(members.map((member) => [member.id, member])),
    [members]
  );

  return { members, memberById, schedules, loading, error, reload };
}
