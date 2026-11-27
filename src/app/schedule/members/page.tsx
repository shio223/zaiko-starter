/**
 * スケジュール：社員マスタ
 */
import type { Metadata } from "next";
import { MemberMasterPanel } from "@/components/schedule/MemberMasterPanel";
import { ScheduleShell } from "@/components/schedule/ScheduleShell";

export const metadata: Metadata = {
  title: "社員の登録 - スケジュール",
};

export default function ScheduleMembersPage() {
  return (
    <ScheduleShell>
      <MemberMasterPanel />
    </ScheduleShell>
  );
}
