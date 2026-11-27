/**
 * Supabase スケジュール管理テーブル操作
 *
 * テーブル: schedule_members / schedules / schedule_assignments（016）
 * 在庫系テーブル（products / inventory_transactions など）には触れない。
 */
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import type {
  Schedule,
  ScheduleInput,
  ScheduleMember,
} from "@/lib/types/schedule";

const MEMBERS_TABLE = "schedule_members";
const SCHEDULES_TABLE = "schedules";
const SAVE_SCHEDULE_RPC = "save_schedule";
const SET_SCHEDULE_RETURNED_RPC = "set_schedule_returned";

const MEMBERS_SELECT = "id,name,display_order,is_active,created_at,updated_at";
const SCHEDULES_SELECT =
  "id,schedule_date,entry_type,customer_name,site_name,equipment_name,inspection_type," +
  "start_time,end_time,notes,source_type,source_id,returned_at,created_at,updated_at," +
  "schedule_assignments(member_id)";

export const SCHEDULE_TABLES_MISSING_MESSAGE =
  "スケジュール用のテーブルがまだ作成されていません。supabase/migrations/016_create_schedules.sql を Supabase に適用してください。";

function getSupabaseClient() {
  return createBrowserSupabaseClient();
}

function toScheduleError(error: { message: string; code?: string }): Error {
  const missing =
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.message.includes("does not exist") ||
    error.message.includes("Could not find");
  return new Error(missing ? SCHEDULE_TABLES_MISSING_MESSAGE : error.message);
}

type ScheduleRow = Omit<Schedule, "member_ids" | "start_time" | "end_time"> & {
  start_time: string | null;
  end_time: string | null;
  schedule_assignments: { member_id: string }[] | null;
};

/** DBの "09:00:00" を入力欄向けの "09:00" にそろえる */
function toHourMinute(time: string | null): string | null {
  return time ? time.slice(0, 5) : null;
}

function toSchedule(row: ScheduleRow): Schedule {
  const { schedule_assignments: assignments, ...rest } = row;
  return {
    ...rest,
    start_time: toHourMinute(row.start_time),
    end_time: toHourMinute(row.end_time),
    member_ids: (assignments ?? []).map((a) => a.member_id),
  };
}

// ------------------------------------------------------------
// 社員マスタ
// ------------------------------------------------------------

/** 表示順で取得（非表示の人も含む。過去の予定に名前を出すため） */
export async function fetchScheduleMembers(): Promise<ScheduleMember[]> {
  const { data, error } = await getSupabaseClient()
    .from(MEMBERS_TABLE)
    .select(MEMBERS_SELECT)
    .order("display_order", { ascending: true })
    .order("name", { ascending: true });

  if (error) {
    throw toScheduleError(error);
  }
  return (data ?? []) as ScheduleMember[];
}

export async function createScheduleMember(
  name: string,
  displayOrder: number
): Promise<ScheduleMember> {
  const { data, error } = await getSupabaseClient()
    .from(MEMBERS_TABLE)
    .insert({ name: name.trim(), display_order: displayOrder, is_active: true })
    .select(MEMBERS_SELECT)
    .single();

  if (error) {
    throw toScheduleError(error);
  }
  return data as ScheduleMember;
}

export async function updateScheduleMember(
  id: string,
  patch: Partial<Pick<ScheduleMember, "name" | "display_order" | "is_active">>
): Promise<void> {
  const payload = patch.name === undefined ? patch : { ...patch, name: patch.name.trim() };
  const { error } = await getSupabaseClient()
    .from(MEMBERS_TABLE)
    .update(payload)
    .eq("id", id);

  if (error) {
    throw toScheduleError(error);
  }
}

// ------------------------------------------------------------
// 予定
// ------------------------------------------------------------

/** 期間内（両端含む）の予定を担当者IDつきで取得 */
export async function fetchSchedulesInRange(
  fromDate: string,
  toDate: string
): Promise<Schedule[]> {
  const { data, error } = await getSupabaseClient()
    .from(SCHEDULES_TABLE)
    .select(SCHEDULES_SELECT)
    .gte("schedule_date", fromDate)
    .lte("schedule_date", toDate)
    .order("schedule_date", { ascending: true })
    .order("start_time", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true });

  if (error) {
    throw toScheduleError(error);
  }
  return ((data ?? []) as unknown as ScheduleRow[]).map(toSchedule);
}

/** 新規（id なし）または更新。担当者もまとめて1トランザクションで保存 */
export async function saveSchedule(
  input: ScheduleInput,
  id?: string
): Promise<string> {
  const { member_ids: memberIds, ...schedule } = input;
  const { data, error } = await getSupabaseClient().rpc(SAVE_SCHEDULE_RPC, {
    p_id: id ?? null,
    p_schedule: schedule,
    p_member_ids: memberIds,
  });

  if (error) {
    throw toScheduleError(error);
  }
  return data as string;
}

/**
 * お客様先の予定の帰社状態を設定する（true = 帰社済み / false = 取り消し）。
 * 帰社済みに戻す場合も最初の帰社日時は DB 側で維持される。
 * 予定が無い・お客様先でない場合は例外になる。
 */
export async function setScheduleReturned(
  scheduleId: string,
  returned: boolean
): Promise<Pick<Schedule, "id" | "returned_at">> {
  const { data, error } = await getSupabaseClient().rpc(SET_SCHEDULE_RETURNED_RPC, {
    p_schedule_id: scheduleId,
    p_returned: returned,
  });

  if (error) {
    throw toScheduleError(error);
  }

  // RETURNS TABLE は通常配列。環境によっては1件オブジェクトになることもある
  const payload = data as
    | Pick<Schedule, "id" | "returned_at">
    | Pick<Schedule, "id" | "returned_at">[]
    | null;
  const row = Array.isArray(payload) ? payload[0] : payload;
  if (!row || row.id !== scheduleId) {
    throw new Error("帰社状態の更新結果を確認できませんでした。");
  }
  return {
    id: row.id,
    returned_at: row.returned_at ?? null,
  };
}

/** 予定を削除（担当者の関連は ON DELETE CASCADE で消える） */
export async function deleteSchedule(id: string): Promise<void> {
  const { error } = await getSupabaseClient()
    .from(SCHEDULES_TABLE)
    .delete()
    .eq("id", id);

  if (error) {
    throw toScheduleError(error);
  }
}
