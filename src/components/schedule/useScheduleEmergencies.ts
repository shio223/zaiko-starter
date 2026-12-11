"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchEmergenciesForSchedules } from "@/lib/supabase/schedule-emergencies";
import type { ScheduleEmergency } from "@/lib/types/schedule";

/**
 * 表示中の予定に紐付く突発対応を読み込む。
 * 読み込み中も前の内容を表示し続ける（画面がちらつかない）。
 */
export function useScheduleEmergencies(scheduleIds: string[]) {
  const [emergencies, setEmergencies] = useState<ScheduleEmergency[]>([]);
  const [supported, setSupported] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const idsKey = scheduleIds.join(",");

  const reload = useCallback(async () => {
    const ids = idsKey ? idsKey.split(",") : [];
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    try {
      const result = await fetchEmergenciesForSchedules(ids);
      if (requestId !== requestRef.current) {
        return;
      }
      setEmergencies((current) =>
        JSON.stringify(current) === JSON.stringify(result.emergencies) ? current : result.emergencies
      );
      setSupported(result.supported);
      setError(null);
    } catch (err) {
      if (requestId === requestRef.current) {
        setError(err instanceof Error ? err.message : "突発対応を読み込めませんでした。");
      }
    }
  }, [idsKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { emergencies, supported, error, reload };
}
