/**
 * スケジュール：営業日・休日の個別設定
 */
import type { Metadata } from "next";
import { BusinessDaysPanel } from "@/components/schedule/BusinessDaysPanel";
import { ScheduleShell } from "@/components/schedule/ScheduleShell";

export const metadata: Metadata = {
  title: "営業日設定 - スケジュール",
};

export default function ScheduleBusinessDaysPage() {
  return (
    <ScheduleShell>
      <BusinessDaysPanel />
    </ScheduleShell>
  );
}
