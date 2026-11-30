import type { Schedule, ScheduleMember } from "@/lib/types/schedule";
import {
  SCHEDULE_ENTRY_TYPE_LABELS,
  scheduleRequesterNote,
  scheduleTitle,
} from "@/lib/types/schedule";
import { formatTimeRange } from "@/lib/utils/schedule-date";

type ScheduleTicketProps = {
  schedule: Schedule;
  members: ScheduleMember[];
  onOpen: () => void;
};

/** 月間予定の「紙のチケット」風カード */
export function ScheduleTicket({ schedule, members, onOpen }: ScheduleTicketProps) {
  const names = members.map((member) => member.name).join("・");
  const timeRange = formatTimeRange(schedule.start_time, schedule.end_time);
  const requester = scheduleRequesterNote(schedule);

  if (schedule.entry_type !== "visit") {
    const isOffice = schedule.entry_type === "office";
    return (
      <button
        type="button"
        onClick={onOpen}
        className={`w-full max-w-full rounded-lg border-2 px-3 py-2.5 text-left text-lg font-bold shadow-sm sm:w-60 ${
          isOffice
            ? "border-emerald-300 bg-emerald-50 text-emerald-900"
            : "border-slate-300 bg-slate-100 text-slate-700"
        }`}
      >
        <span className="break-words">
          {SCHEDULE_ENTRY_TYPE_LABELS[schedule.entry_type]}：{names || "—"}
        </span>
        {timeRange && <span className="mt-0.5 block font-normal text-slate-600">{timeRange}</span>}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full max-w-full rounded-lg border-2 border-amber-300 border-l-8 border-l-orange-500 bg-amber-50 px-3 py-2.5 text-left shadow-sm transition hover:bg-amber-100 sm:w-60"
    >
      <div className="break-words text-xl font-bold leading-snug text-slate-900">
        {scheduleTitle(schedule)}
      </div>
      {requester && (
        <div className="mt-0.5 break-words text-base leading-snug text-slate-600">
          依頼者：{requester}
        </div>
      )}
      {schedule.equipment_name && (
        <div className="mt-1 break-words text-base leading-snug text-slate-800">
          作業・機器：{schedule.equipment_name}
        </div>
      )}
      {schedule.red_note && (
        <div className="mt-1 break-words text-lg font-bold leading-snug text-red-600">{schedule.red_note}</div>
      )}
      {(schedule.inspection_type || timeRange) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {schedule.inspection_type && (
            <span className="rounded-md bg-orange-600 px-2 py-0.5 text-base font-bold text-white">
              {schedule.inspection_type}
            </span>
          )}
          {timeRange && <span className="text-base text-slate-700">{timeRange}</span>}
        </div>
      )}
      <div className="mt-1.5 break-words text-lg font-bold leading-snug text-slate-900">
        担当：{names || "未定"}
      </div>
    </button>
  );
}
