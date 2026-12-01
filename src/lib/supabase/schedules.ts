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
const SAVE_SCANNED_SCHEDULE_RPC = "save_scanned_schedule";
const SET_SCHEDULE_RETURNED_RPC = "set_schedule_returned";

const MEMBERS_SELECT = "id,name,display_order,is_active,created_at,updated_at";
const SCHEDULES_SELECT_BASE =
  "id,schedule_date,entry_type,customer_name,site_name,equipment_name,inspection_type," +
  "start_time,end_time,notes,source_type,source_id,returned_at,created_at,updated_at," +
  "schedule_assignments(member_id)";
/** 022 適用後に増える列（赤文字メモ） */
const SCHEDULES_SELECT_WITH_RED = `${SCHEDULES_SELECT_BASE},red_note`;

export const SCHEDULE_TABLES_MISSING_MESSAGE =
  "スケジュール用のテーブルがまだ作成されていません。supabase/migrations/016_create_schedules.sql を Supabase に適用してください。";

function getSupabaseClient() {
  return createBrowserSupabaseClient();
}

export const ENTRY_TYPE_MISSING_MESSAGE =
  "検定・研修を保存できませんでした。supabase/migrations/024_schedule_day_info.sql を Supabase に適用してください。";

function toScheduleError(error: { message: string; code?: string }): Error {
  // 024 の適用前は、検定・研修の種類が制約で拒否される
  if (error.code === "23514" && error.message.includes("schedules_entry_type_check")) {
    return new Error(ENTRY_TYPE_MISSING_MESSAGE);
  }
  const missing =
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.message.includes("does not exist") ||
    error.message.includes("Could not find");
  return new Error(missing ? SCHEDULE_TABLES_MISSING_MESSAGE : error.message);
}

type ScheduleRow = Omit<Schedule, "member_ids" | "start_time" | "end_time" | "red_note"> & {
  start_time: string | null;
  end_time: string | null;
  red_note?: string | null;
  schedule_assignments: { member_id: string }[] | null;
};

// ------------------------------------------------------------
// 赤文字メモ（022）の有無
//
// 022 を適用する前は schedules.red_note が無いため、赤文字メモは従来どおり備考の先頭に入れて保存する。
// ------------------------------------------------------------

let redNoteColumn: boolean | null = null;
let redNoteProbe: Promise<boolean> | null = null;

function isMissingColumnError(error: { message: string; code?: string }, column: string): boolean {
  return error.code === "42703" || error.code === "PGRST204" || error.message.includes(column);
}

function isMissingFunctionError(error: { message: string; code?: string }): boolean {
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    error.message.includes("Could not find the function")
  );
}

/** 赤文字メモ（schedules.red_note）を保存できるか。022 適用前は false */
export async function isRedNoteSupported(): Promise<boolean> {
  if (redNoteColumn !== null) {
    return redNoteColumn;
  }
  if (!redNoteProbe) {
    redNoteProbe = (async () => {
      const { error } = await getSupabaseClient().from(SCHEDULES_TABLE).select("red_note").limit(1);
      if (error && !isMissingColumnError(error, "red_note")) {
        redNoteProbe = null; // 通信エラーなどは判定せず、次回やり直す
        throw toScheduleError(error);
      }
      redNoteColumn = !error;
      return redNoteColumn;
    })();
  }
  return redNoteProbe;
}

/** 赤文字メモを備考の先頭に入れる（022 適用前の保存形式） */
export function mergeRedNoteIntoNotes(redNote: string, notes: string): string {
  const red = redNote.trim();
  if (!red) {
    return notes;
  }
  const lines = notes.split(/\r?\n/);
  if (lines[0]?.trim() === red) {
    return notes;
  }
  return notes.trim() ? `${red}\n${notes}` : red;
}

/** DBの "09:00:00" を入力欄向けの "09:00" にそろえる */
function toHourMinute(time: string | null): string | null {
  return time ? time.slice(0, 5) : null;
}

function toSchedule(row: ScheduleRow): Schedule {
  const { schedule_assignments: assignments, red_note: redNote, ...rest } = row;
  return {
    ...rest,
    red_note: redNote ?? "",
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
  const query = (select: string) =>
    getSupabaseClient()
      .from(SCHEDULES_TABLE)
      .select(select)
      .gte("schedule_date", fromDate)
      .lte("schedule_date", toDate)
      .order("schedule_date", { ascending: true })
      .order("start_time", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true });

  let { data, error } = await query(redNoteColumn === false ? SCHEDULES_SELECT_BASE : SCHEDULES_SELECT_WITH_RED);
  if (error && redNoteColumn !== false && isMissingColumnError(error, "red_note")) {
    redNoteColumn = false;
    ({ data, error } = await query(SCHEDULES_SELECT_BASE));
  } else if (!error && redNoteColumn === null) {
    redNoteColumn = true;
  }

  if (error) {
    throw toScheduleError(error);
  }
  return ((data ?? []) as unknown as ScheduleRow[]).map(toSchedule);
}

/** 保存する内容を、DB の対応状況（022 適用の有無）に合わせる */
async function toSchedulePayload(input: ScheduleInput): Promise<Record<string, unknown>> {
  const { member_ids: _memberIds, red_note: redNote, ...schedule } = input;
  void _memberIds;
  if (redNote === undefined) {
    return schedule;
  }
  if (await isRedNoteSupported()) {
    return { ...schedule, red_note: redNote.trim() };
  }
  return { ...schedule, notes: mergeRedNoteIntoNotes(redNote, schedule.notes) };
}

/** 新規（id なし）または更新。担当者もまとめて1トランザクションで保存 */
export async function saveSchedule(
  input: ScheduleInput,
  id?: string
): Promise<string> {
  const { data, error } = await getSupabaseClient().rpc(SAVE_SCHEDULE_RPC, {
    p_id: id ?? null,
    p_schedule: await toSchedulePayload(input),
    p_member_ids: input.member_ids,
  });

  if (error) {
    throw toScheduleError(error);
  }
  return data as string;
}

export type ScannedSaveResult = {
  id: string;
  /** false = 同じ用紙の予定が既に登録されていた（新しくは作っていない） */
  created: boolean;
  /** DB 側で二重登録を防げたか（022 適用前は false。画面側の防止だけになる） */
  serverGuarded: boolean;
};

/**
 * 紙スキャンの用紙1枚を予定として登録する。scanKey は用紙ごとに画面で作る ID。
 * 同じ scanKey で再送しても（通信エラー後のやり直し・連打）、DB 側で予定は1件だけになる（022 適用後）。
 */
export async function saveScannedSchedule(scanKey: string, input: ScheduleInput): Promise<ScannedSaveResult> {
  const { data, error } = await getSupabaseClient().rpc(SAVE_SCANNED_SCHEDULE_RPC, {
    p_scan_key: scanKey,
    p_schedule: await toSchedulePayload(input),
    p_member_ids: input.member_ids,
  });
  if (error) {
    if (isMissingFunctionError(error)) {
      // 022 適用前：通常の登録（画面側で二重登録を防ぐ）
      try {
        return { id: await saveSchedule(input), created: true, serverGuarded: false };
      } catch (fallbackError) {
        throw Object.assign(
          fallbackError instanceof Error ? fallbackError : new Error(String(fallbackError)),
          { serverGuarded: false }
        );
      }
    }
    throw toScheduleError(error);
  }
  const rows = (Array.isArray(data) ? data : [data]) as { saved_id: string; was_created: boolean }[];
  const row = rows[0];
  if (!row?.saved_id) {
    throw new Error("予定の登録結果を確認できませんでした。予定一覧を確認してください。");
  }
  return { id: row.saved_id, created: Boolean(row.was_created), serverGuarded: true };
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
