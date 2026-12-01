/**
 * 休み希望・日付ごとの備考（024）の Supabase 操作
 *
 * テーブル: schedule_day_off_requests / schedule_day_notes
 * 予定（schedules）には書き込まない。024 が未適用のときは「使えない」ことを呼び出し側に伝える。
 */
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import type { DayOffRequest, ScheduleDayNote } from "@/lib/types/schedule";

const OFF_TABLE = "schedule_day_off_requests";
const NOTE_TABLE = "schedule_day_notes";
const SAVE_OFF_RPC = "save_day_off_requests";
const SAVE_NOTE_RPC = "save_schedule_day_note";

const OFF_SELECT = "id,request_date,member_id,created_at,created_by";
const NOTE_SELECT = "note_date,note,updated_at";

export const DAY_INFO_MISSING_MESSAGE =
  "休み希望・日付ごとの備考の保存先がまだ作成されていません。supabase/migrations/024_schedule_day_info.sql を Supabase に適用してください。";

type DbError = { message: string; code?: string };

function isMissing(error: DbError): boolean {
  return (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.code === "PGRST200" ||
    error.message.includes("Could not find") ||
    error.message.includes("does not exist")
  );
}

function toError(error: DbError): Error {
  return new Error(isMissing(error) ? DAY_INFO_MISSING_MESSAGE : error.message);
}

export type DayInfoFetchResult = {
  dayOffRequests: DayOffRequest[];
  dayNotes: ScheduleDayNote[];
  /** false = 024 が未適用（休み希望・日付ごとの備考は使えない） */
  supported: boolean;
};

/** 期間内（両端含む）の休み希望と日付ごとの備考を取得する */
export async function fetchDayInfoInRange(fromDate: string, toDate: string): Promise<DayInfoFetchResult> {
  const client = createBrowserSupabaseClient();
  const [off, note] = await Promise.all([
    client
      .from(OFF_TABLE)
      .select(OFF_SELECT)
      .gte("request_date", fromDate)
      .lte("request_date", toDate)
      .order("request_date", { ascending: true }),
    client
      .from(NOTE_TABLE)
      .select(NOTE_SELECT)
      .gte("note_date", fromDate)
      .lte("note_date", toDate)
      .order("note_date", { ascending: true }),
  ]);

  for (const error of [off.error, note.error]) {
    if (error) {
      if (isMissing(error)) {
        return { dayOffRequests: [], dayNotes: [], supported: false };
      }
      throw new Error(error.message);
    }
  }
  return {
    dayOffRequests: (off.data ?? []) as DayOffRequest[],
    dayNotes: (note.data ?? []) as ScheduleDayNote[],
    supported: true,
  };
}

/** その日の休み希望者を全員分保存する（空 = その日の休み希望をすべて削除。予定は変更しない） */
export async function saveDayOffRequests(date: string, memberIds: string[]): Promise<void> {
  const { error } = await createBrowserSupabaseClient().rpc(SAVE_OFF_RPC, {
    p_date: date,
    p_member_ids: memberIds,
  });
  if (error) {
    throw toError(error);
  }
}

/** その日の共通備考を保存する（空白だけ = 削除） */
export async function saveScheduleDayNote(date: string, note: string): Promise<void> {
  const { error } = await createBrowserSupabaseClient().rpc(SAVE_NOTE_RPC, {
    p_date: date,
    p_note: note,
  });
  if (error) {
    throw toError(error);
  }
}
