"use client";

import { useEffect, useRef } from "react";
import { authedFetch } from "@/lib/api/authed-fetch";
import { useScheduleDisplay } from "@/components/schedule/schedule-display";

const POLL_MS = 30_000;
const RETRY_MS = 5_000;

/** 認証済みAPIで差分を確認し、変化があったときだけ再取得する */
export function useScheduleLiveSync(
  fromDate: string,
  toDate: string,
  onChanged: () => void | Promise<void>
) {
  const { setConnection, markUpdated } = useScheduleDisplay();
  const revisionRef = useRef<string | null>(null);
  const forceRefreshRef = useRef(false);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let inFlight = false;
    let queued = false;
    revisionRef.current = null;
    forceRefreshRef.current = false;

    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void check();
      }, delay);
    };

    const check = async () => {
      if (stopped) return;
      if (inFlight) {
        queued = true;
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setConnection("offline");
        forceRefreshRef.current = true;
        schedule(RETRY_MS);
        return;
      }
      inFlight = true;
      try {
        const params = new URLSearchParams({ from: fromDate, to: toDate });
        const res = await authedFetch(`/api/bff/schedules/revision?${params}`);
        if (!res.ok) {
          setConnection("reconnecting");
          forceRefreshRef.current = true;
          schedule(RETRY_MS);
          return;
        }
        const body = (await res.json()) as { revision?: string };
        const revision = body.revision ?? "";
        setConnection("online");
        const shouldRefresh =
          forceRefreshRef.current ||
          (revisionRef.current !== null && revision !== revisionRef.current);
        forceRefreshRef.current = false;
        revisionRef.current = revision;
        if (shouldRefresh) {
          await onChangedRef.current();
        }
        markUpdated();
        schedule(POLL_MS);
      } catch {
        setConnection(navigator.onLine === false ? "offline" : "reconnecting");
        forceRefreshRef.current = true;
        schedule(RETRY_MS);
      } finally {
        inFlight = false;
        if (queued) {
          queued = false;
          schedule(400);
        }
      }
    };

    const onOnline = () => {
      setConnection("reconnecting");
      forceRefreshRef.current = true;
      schedule(200);
    };
    const onOffline = () => {
      forceRefreshRef.current = true;
      setConnection("offline");
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule(200);
    };

    const onRefresh = () => {
      forceRefreshRef.current = true;
      schedule(200);
    };
    window.addEventListener("zaiko-schedule-refresh", onRefresh);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    schedule(800);

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("zaiko-schedule-refresh", onRefresh);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fromDate, toDate, markUpdated, setConnection]);
}
