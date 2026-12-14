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
    const silent = Boolean(options?.silent);
    if (!silent) {
      setLoading(true);
    }

    try {
      // 自動更新（silent）は予定だけ再取得。社員マスタは TTL キャッシュを優先。
      const [loadedMembers, loadedSchedules] = await Promise.all([
        fetchScheduleMembers({ allowCache: true }),
        fetchSchedulesInRange(fromDate, toDate),
      ]);
      if (requestId !== requestIdRef.current) {
        return;
      }
      // silent かつ同じ社員一覧なら setState を避けて再描画を抑える
      setMembers((current) => {
        if (silent && current.length > 0 && sameMemberList(current, loadedMembers)) {
          return current;
        }
        return sameMemberList(current, loadedMembers) ? current : loadedMembers;
      });
      setSchedules((current) =>
        sameScheduleList(current, loadedSchedules) ? current : loadedSchedules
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
  // 自動更新向けの軽量比較（更新日時＋担当者）
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.id !== right.id ||
      left.updated_at !== right.updated_at ||
      left.returned_at !== right.returned_at ||
      left.member_ids.length !== right.member_ids.length ||
      left.member_ids.some((id, index) => id !== right.member_ids[index])
    ) {
      return false;
    }
  }
  return true;
}
