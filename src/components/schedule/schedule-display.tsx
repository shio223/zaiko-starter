"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useAuthLock } from "@/components/auth/AuthLockProvider";

type ConnectionState = "online" | "offline" | "reconnecting";

type ScheduleDisplayValue = {
  /** 常時表示（事務所の常時表示ボタン、または閲覧専用端末） */
  alwaysOn: boolean;
  /** 書き込み不可 */
  readOnly: boolean;
  /** 閲覧専用端末（端末管理で指定）。日付・月の切替は許可 */
  lockedDisplay: boolean;
  lastUpdatedAt: number | null;
  connection: ConnectionState;
  enterAlwaysOn: () => void;
  exitAlwaysOn: () => void;
  markUpdated: () => void;
  setConnection: (state: ConnectionState) => void;
};

const ScheduleDisplayContext = createContext<ScheduleDisplayValue>({
  alwaysOn: false,
  readOnly: false,
  lockedDisplay: false,
  lastUpdatedAt: null,
  connection: "online",
  enterAlwaysOn: () => undefined,
  exitAlwaysOn: () => undefined,
  markUpdated: () => undefined,
  setConnection: () => undefined,
});

export function useScheduleDisplay(): ScheduleDisplayValue {
  return useContext(ScheduleDisplayContext);
}

export function ScheduleDisplayProvider({ children }: { children: ReactNode }) {
  const { scheduleDisplay } = useAuthLock();
  const [alwaysOn, setAlwaysOn] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [connection, setConnectionState] = useState<ConnectionState>("online");

  const markUpdated = useCallback(() => {
    setLastUpdatedAt(Date.now());
  }, []);

  const setConnection = useCallback((state: ConnectionState) => {
    setConnectionState((current) => (current === state ? current : state));
  }, []);

  const enterAlwaysOn = useCallback(() => {
    if (window.location.pathname !== "/schedule") {
      window.location.assign("/schedule?display=always");
      return;
    }
    setAlwaysOn(true);
    const url = new URL(window.location.href);
    url.searchParams.set("display", "always");
    // 事務所の常時表示は今日から開始
    url.searchParams.delete("date");
    window.history.replaceState(null, "", `${url.pathname}?${url.searchParams.toString()}`);
    const root = document.documentElement as HTMLElement & {
      requestFullscreen?: () => Promise<void>;
      webkitRequestFullscreen?: () => void;
    };
    try {
      if (root.requestFullscreen) {
        void root.requestFullscreen();
      } else if (root.webkitRequestFullscreen) {
        root.webkitRequestFullscreen();
      }
    } catch {
      // 全画面表示に対応していないブラウザでは、画面いっぱいの表示だけを使う
    }
  }, []);

  const exitAlwaysOn = useCallback(() => {
    if (scheduleDisplay) return;
    setAlwaysOn(false);
    const doc = document as Document & {
      webkitExitFullscreen?: () => void;
      webkitFullscreenElement?: Element | null;
    };
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen();
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
    } catch {
      // 全画面解除に失敗しても表示モードは終了する
    }
    if (window.location.pathname === "/schedule") {
      window.history.replaceState(null, "", "/schedule");
    }
  }, [scheduleDisplay]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("display") === "always" && window.location.pathname === "/schedule") {
      setAlwaysOn(true);
    }
  }, []);

  useEffect(() => {
    if (scheduleDisplay) setAlwaysOn(true);
  }, [scheduleDisplay]);

  useEffect(() => {
    if (!alwaysOn || scheduleDisplay) return;
    let lock: { release: () => Promise<void> } | null = null;
    let cancelled = false;

    const requestLock = async () => {
      const wakeLock = (
        navigator as Navigator & {
          wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
        }
      ).wakeLock;
      if (!wakeLock || document.visibilityState !== "visible") return;
      try {
        const next = await wakeLock.request("screen");
        if (cancelled) {
          void next.release();
          return;
        }
        lock = next;
      } catch {
        // 画面消灯防止に対応していない、または許可されない場合はそのまま表示する
      }
    };

    void requestLock();
    const onVisible = () => {
      if (document.visibilityState === "visible") void requestLock();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (lock) void lock.release();
    };
  }, [alwaysOn, scheduleDisplay]);

  const value = useMemo<ScheduleDisplayValue>(
    () => ({
      alwaysOn: alwaysOn || scheduleDisplay,
      readOnly: alwaysOn || scheduleDisplay,
      lockedDisplay: scheduleDisplay,
      lastUpdatedAt,
      connection,
      enterAlwaysOn,
      exitAlwaysOn,
      markUpdated,
      setConnection,
    }),
    [
      alwaysOn,
      scheduleDisplay,
      lastUpdatedAt,
      connection,
      enterAlwaysOn,
      exitAlwaysOn,
      markUpdated,
      setConnection,
    ]
  );

  return <ScheduleDisplayContext.Provider value={value}>{children}</ScheduleDisplayContext.Provider>;
}
