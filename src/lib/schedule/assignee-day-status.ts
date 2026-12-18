import { normalizeDayOffPeriod, type DayOffPeriod } from "@/lib/schedule/day-off-period";
import { scheduleTitle, type ScheduleEntryType } from "@/lib/types/schedule";

export type AssigneeOffKind = "request" | "confirmed" | "fixed";

export type AssigneeOffNote = {
  kind: AssigneeOffKind;
  period: DayOffPeriod;
  label: string;
};

type OffTimeSource = {
  id: string;
  entry_type: ScheduleEntryType;
  schedule_date: string;
  start_time: string | null;
  end_time: string | null;
  member_ids: string[];
  customer_name: string;
  site_name: string;
};

function hhmm(value: string): string {
  return value.slice(0, 5);
}

/** 確定休みの時間帯。時刻が無ければ終日。正午より前だけなら午前、正午以降だけなら午後 */
export function periodFromOffTimes(
  startTime: string | null,
  endTime: string | null
): DayOffPeriod {
  if (!startTime && !endTime) return "all_day";
  const start = hhmm(startTime ?? "00:00");
  const end = hhmm(endTime ?? "23:59");
  if (end <= "12:00") return "am";
  if (start >= "12:00") return "pm";
  return "all_day";
}

export function assigneeOffLabel(kind: AssigneeOffKind, period: DayOffPeriod): string {
  if (kind === "fixed") return "固定休み（終日）";
  if (kind === "request") {
    if (period === "am") return "休み希望（午前）";
    if (period === "pm") return "休み希望（午後）";
    return "休み希望（終日）";
  }
  if (period === "am") return "確定休み（午前）";
  if (period === "pm") return "確定休み（午後）";
  return "確定休み（終日）";
}

export function buildAssigneeDayFacts(input: {
  memberId: string;
  /** 参照する予定日の予定だけを渡す */
  schedules: OffTimeSource[];
  excludeScheduleId?: string | null;
  /** その日の休み希望。無ければ undefined */
  requestPeriod?: string;
  /** 固定休曜日がその日に効いている。臨時出勤の日は false */
  fixedOff?: boolean;
}): { offNotes: AssigneeOffNote[]; elsewhere: string[] } {
  const offNotes: AssigneeOffNote[] = [];
  if (input.requestPeriod !== undefined) {
    const period = normalizeDayOffPeriod(input.requestPeriod);
    offNotes.push({
      kind: "request",
      period,
      label: assigneeOffLabel("request", period),
    });
  }
  if (input.fixedOff) {
    offNotes.push({
      kind: "fixed",
      period: "all_day",
      label: assigneeOffLabel("fixed", "all_day"),
    });
  }

  const elsewhere: string[] = [];
  for (const schedule of input.schedules) {
    if (input.excludeScheduleId && schedule.id === input.excludeScheduleId) continue;
    if (schedule.id.startsWith("virtual-off-")) continue;
    if (!schedule.member_ids.includes(input.memberId)) continue;
    if (schedule.entry_type === "off") {
      const period = periodFromOffTimes(schedule.start_time, schedule.end_time);
      const label = assigneeOffLabel("confirmed", period);
      if (!offNotes.some((note) => note.label === label)) {
        offNotes.push({ kind: "confirmed", period, label });
      }
      continue;
    }
    const title = scheduleTitle(schedule);
    if (title && !elsewhere.includes(title)) elsewhere.push(title);
  }

  return { offNotes, elsewhere };
}

/**
 * 担当追加の確認が必要か。
 * 終日は常に必要。半休は予定と重なるとき必要。
 * 時刻が無い、または開始・終了の片方だけで重なりを判断できないときも必要。
 * 重ならないと分かる半休だけ確認しない。
 */
export function assigneeOffNeedsConfirm(
  period: DayOffPeriod,
  schedule: { start_time: string | null; end_time: string | null }
): boolean {
  if (period === "all_day") return true;
  const start = schedule.start_time ? hhmm(schedule.start_time) : null;
  const end = schedule.end_time ? hhmm(schedule.end_time) : null;
  if (!start && !end) return true;
  if (start && end) {
    return period === "am" ? start < "12:00" : end > "12:00";
  }
  if (start) {
    // 終了が無い。午前休は開始が正午より前なら重なる。正午以降に始まる予定は午前と重ならない。
    // 午後休は、正午以降の開始なら重なる。それより前の開始は終了が分からない。
    if (period === "am") return start < "12:00";
    return true;
  }
  // 開始が無い。午後休は終了が正午より後なら重なる。正午までに終わる予定は午後と重ならない。
  // 午前休は、正午までに終わるなら午前に収まる。それより後の終了は開始が分からない。
  if (period === "pm") return (end ?? "23:59") > "12:00";
  return true;
}

/** 終日、重なる半休、時刻が足りず重なりを判断できない半休を警告対象にする */
export function conflictingOffNotes(
  notes: AssigneeOffNote[],
  schedule: { start_time: string | null; end_time: string | null }
): AssigneeOffNote[] {
  return notes.filter((note) => assigneeOffNeedsConfirm(note.period, schedule));
}

/** 担当に加える直前の確認。休みデータは変更しない。重ならない半休は確認しない */
export function confirmOffAssignment(
  memberName: string,
  notes: AssigneeOffNote[],
  schedule: { start_time: string | null; end_time: string | null }
): boolean {
  const conflicts = conflictingOffNotes(notes, schedule);
  if (conflicts.length === 0) return true;
  const detail = conflicts.map((note) => note.label).join("、");
  return window.confirm(
    `${memberName}さんは${detail}です。この予定の担当にしますか？\n休み希望、確定休み、固定休みの登録は変わりません。`
  );
}
