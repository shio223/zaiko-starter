"use client";

import { useCallback, useEffect, useState } from "react";
import { authedFetch } from "@/lib/api/authed-fetch";
import { rangeOverlapsPastCalendar } from "@/lib/service-records/windows";
import type { Schedule } from "@/lib/types/schedule";

export function usePastCalendarTickets(fromDate: string, toDate: string) {
  const [tickets, setTickets] = useState<Schedule[]>([]);

  const reload = useCallback(async () => {
    if (!rangeOverlapsPastCalendar(fromDate, toDate)) {
      setTickets([]);
      return;
    }
    const res = await authedFetch(
      `/api/bff/service-records/calendar?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`
    );
    if (!res.ok) {
      setTickets([]);
      return;
    }
    const body = (await res.json()) as { data?: Schedule[] };
    setTickets(body.data ?? []);
  }, [fromDate, toDate]);

  useEffect(() => {
    void reload().catch(() => setTickets([]));
  }, [reload]);

  return { tickets, reloadPastTickets: reload };
}
