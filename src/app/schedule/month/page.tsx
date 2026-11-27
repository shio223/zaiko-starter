/**
 * スケジュール：月間予定（?ym=YYYY-MM で年月指定）
 */
import { Suspense } from "react";
import type { Metadata } from "next";
import { MonthBoard } from "@/components/schedule/MonthBoard";
import { ScheduleShell } from "@/components/schedule/ScheduleShell";

export const metadata: Metadata = {
  title: "月間予定 - スケジュール",
};

export default function ScheduleMonthPage() {
  return (
    <ScheduleShell>
      <Suspense fallback={<p className="py-10 text-center text-2xl text-slate-500">読み込み中…</p>}>
        <MonthBoard />
      </Suspense>
    </ScheduleShell>
  );
}
