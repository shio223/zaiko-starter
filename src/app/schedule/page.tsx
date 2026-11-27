/**
 * スケジュール：今日の配置（?date=YYYY-MM-DD で日付指定）
 */
import { Suspense } from "react";
import type { Metadata } from "next";
import { ScheduleShell } from "@/components/schedule/ScheduleShell";
import { TodayBoard } from "@/components/schedule/TodayBoard";

export const metadata: Metadata = {
  title: "今日の配置 - スケジュール",
};

export default function ScheduleTodayPage() {
  return (
    <ScheduleShell>
      <Suspense fallback={<p className="py-10 text-center text-2xl text-slate-500">読み込み中…</p>}>
        <TodayBoard />
      </Suspense>
    </ScheduleShell>
  );
}
