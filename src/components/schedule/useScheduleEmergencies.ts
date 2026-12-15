"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchEmergenciesForSchedules } from "@/lib/supabase/schedule-emergencies";
import type { Schedule, ScheduleEmergency } from "@/lib/types/schedule";

/**
 * 表示中の予定に紐付く突発対応を読み込む。
 * carryOverBefore 指定時は、受付日がそれより前の未対応も取得する（新規 DB 行は作らない）。
 * 読み込み中も前の内容を表示し続ける（画面がちらつかない）。
 */
export function useScheduleEmergencies(
  scheduleIds: string[],
  options?: { carryOverBefore?: string }
) {
  const [emergencies, setEmergencies] = useState<ScheduleEmergency[]>([]);
  const [linkedSchedules, setLinkedSchedules] = useState<Schedule[]>([]);
  const [supported, setSupported] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const idsKey = scheduleIds.join(",");
  const carryOverBefore = options?.carryOverBefore ?? "";

  const reload = useCallback(async () => {
    const ids = idsKey ? idsKey.split(",") : [];
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    try {
      const result = await fetchEmergenciesForSchedules(ids, {
        carryOverBefore: carryOverBefore || undefined,
      });
      if (requestId !== requestRef.current) {
        return;
      }
      setEmergencies((current) =>
        JSON.stringify(current) === JSON.stringify(result.emergencies) ? current : result.emergencies
      );
      setLinkedSchedules((current) =>
        JSON.stringify(current) === JSON.stringify(result.linkedSchedules)
          ? current
          : result.linkedSchedules
      );
      setSupported(result.supported);
      setError(null);
    } catch (err) {
      if (requestId === requestRef.current) {
        setError(err instanceof Error ? err.message : "突発対応を読み込めませんでした。");
      }
    }
  }, [idsKey, carryOverBefore]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { emergencies, linkedSchedules, supported, error, reload };
}
