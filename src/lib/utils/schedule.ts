/**
 * スケジュール表示用の並び替え・担当者まわりの共通処理
 */
import { isOfficeStaffMemberName } from "@/lib/schedule/office-staff";
import type { Schedule, ScheduleEntryType, ScheduleMember } from "@/lib/types/schedule";

const ENTRY_TYPE_ORDER: Record<ScheduleEntryType, number> = {
  visit: 0,
  office: 1,
  off: 2,
  exam: 3,
  training: 4,
  other: 5,
};

/** 同じ日の中では「お客様先 → 事務所 → 休み → 検定 → 研修 → その他」、その中は開始時刻 → 登録順 */
export function compareSchedulesForDisplay(a: Schedule, b: Schedule): number {
  if (a.schedule_date !== b.schedule_date) {
    return a.schedule_date < b.schedule_date ? -1 : 1;
  }
  const typeDiff = ENTRY_TYPE_ORDER[a.entry_type] - ENTRY_TYPE_ORDER[b.entry_type];
  if (typeDiff !== 0) {
    return typeDiff;
  }
  const aTime = a.start_time ?? "99:99";
  const bTime = b.start_time ?? "99:99";
  if (aTime !== bTime) {
    return aTime < bTime ? -1 : 1;
  }
  if (a.created_at === b.created_at) {
    return 0;
  }
  return a.created_at < b.created_at ? -1 : 1;
}

export function groupSchedulesByDate(schedules: Schedule[]): Map<string, Schedule[]> {
  const grouped = new Map<string, Schedule[]>();
  for (const schedule of [...schedules].sort(compareSchedulesForDisplay)) {
    const list = grouped.get(schedule.schedule_date);
    if (list) {
      list.push(schedule);
    } else {
      grouped.set(schedule.schedule_date, [schedule]);
    }
  }
  return grouped;
}

export function compareMembers(a: ScheduleMember, b: ScheduleMember): number {
  if (a.display_order !== b.display_order) {
    return a.display_order - b.display_order;
  }
  return a.name.localeCompare(b.name, "ja");
}

/**
 * 社員選択リストの共通候補。
 * 有効な社員マスタ全員を出し、すでに選択中の非表示社員は外せるよう残す。
 * （所属・役職での絞り込みはしない。自動配置はしない。）
 */
export function getSelectableScheduleMembers(
  members: ScheduleMember[],
  selectedIds: readonly string[] = []
): ScheduleMember[] {
  const selected = new Set(selectedIds);
  return members
    .filter((member) => member.is_active || selected.has(member.id))
    .sort(compareMembers);
}

/**
 * 現場作業担当者の候補。
 * 事務所勤務（衣笠・蔵元・深澤・塩田）は出さない。
 * すでに割り当て済みの場合だけ外せるよう残す（既存データを勝手に消さない）。
 */
export function getSelectableFieldMembers(
  members: ScheduleMember[],
  selectedIds: readonly string[] = []
): ScheduleMember[] {
  const selected = new Set(selectedIds);
  return members
    .filter((member) => {
      if (!(member.is_active || selected.has(member.id))) return false;
      if (selected.has(member.id)) return true;
      return !isOfficeStaffMemberName(member.name);
    })
    .sort(compareMembers);
}

/** 予定の担当者を社員マスタの表示順で返す（マスタに無いIDは除外） */
export function membersOfSchedule(
  schedule: Pick<Schedule, "member_ids">,
  memberById: Map<string, ScheduleMember>
): ScheduleMember[] {
  return schedule.member_ids
    .map((id) => memberById.get(id))
    .filter((member): member is ScheduleMember => Boolean(member))
    .sort(compareMembers);
}

const MAGNET_COLOR_CLASSES = [
  "bg-sky-100 border-sky-400 text-sky-950",
  "bg-amber-100 border-amber-400 text-amber-950",
  "bg-emerald-100 border-emerald-400 text-emerald-950",
  "bg-rose-100 border-rose-400 text-rose-950",
  "bg-violet-100 border-violet-400 text-violet-950",
  "bg-lime-100 border-lime-500 text-lime-950",
  "bg-orange-100 border-orange-400 text-orange-950",
  "bg-teal-100 border-teal-400 text-teal-950",
] as const;

/** 同じ人はどの画面でも同じ色のマグネットになるよう、IDから色を決める */
export function magnetColorClass(memberId: string): string {
  let hash = 0;
  for (let i = 0; i < memberId.length; i += 1) {
    hash = (hash * 31 + memberId.charCodeAt(i)) >>> 0;
  }
  return MAGNET_COLOR_CLASSES[hash % MAGNET_COLOR_CLASSES.length];
}

/** 今日の配置の現場作業員。社長マグネットと同じ黄緑 */
export const FIELD_WORKER_MAGNET_CLASS = "bg-lime-100 border-lime-500 text-lime-950";

/** 現場作業員は黄緑で統一。事務所勤務の4名だけ従来の個人色 */
export function boardMagnetClass(member: { id: string; name: string }): string {
  if (isOfficeStaffMemberName(member.name)) return magnetColorClass(member.id);
  return FIELD_WORKER_MAGNET_CLASS;
}
