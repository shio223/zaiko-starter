"use client";

import { useEffect } from "react";

/** トップ画面表示中に今日・当月の予定を先読みする（認証済み時のみ成功） */
export function PrefetchScheduleOnMount() {
  useEffect(() => {
    void import("@/lib/schedule/prefetch-schedule").then((mod) => {
      void mod.prefetchTodaySchedule();
    });
  }, []);
  return null;
}
