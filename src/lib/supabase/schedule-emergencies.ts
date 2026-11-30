/**
 * 突発対応（023）の Supabase 操作
 *
 * テーブル: schedule_emergencies / schedule_emergency_assignments
 * 元の予定（schedules）は変更しない。023 が未適用のときは「使えない」ことを呼び出し側に伝える。
 */
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import type { ScheduleEmergency, ScheduleEmergencyInput } from "@/lib/types/schedule";

const TABLE = "schedule_emergencies";
const START_RPC = "start_schedule_emergency";
const SAVE_RPC = "save_schedule_emergency";
const RETURNED_RPC = "set_schedule_emergency_returned";
const CANCEL_RPC = "cancel_schedule_emergency";

const SELECT =
  "id,schedule_id,customer_name,site_name,equipment_name,inspection_type,notes,returned_at,created_at,updated_at," +
  "schedule_emergency_assignments(member_id)";

export const EMERGENCY_MISSING_MESSAGE =
  "突発対応の保存先がまだ作成されていません。supabase/migrations/023_create_schedule_emergencies.sql を Supabase に適用してください。";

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
  return new Error(isMissing(error) ? EMERGENCY_MISSING_MESSAGE : error.message);
}

type Row = Omit<ScheduleEmergency, "member_ids"> & {
  schedule_emergency_assignments: { member_id: string }[] | null;
};

function toEmergency(row: Row): ScheduleEmergency {
  const { schedule_emergency_assignments: assignments, ...rest } = row;
  return { ...rest, member_ids: (assignments ?? []).map((a) => a.member_id) };
}

export type EmergencyFetchResult = {
  emergencies: ScheduleEmergency[];
  /** false = 023 が未適用（突発対応は使えない） */
  supported: boolean;
};

/** 指定した予定に紐付く突発対応を取得する */
export async function fetchEmergenciesForSchedules(scheduleIds: string[]): Promise<EmergencyFetchResult> {
  if (scheduleIds.length === 0) {
    return { emergencies: [], supported: true };
  }
  const { data, error } = await createBrowserSupabaseClient()
    .from(TABLE)
    .select(SELECT)
    .in("schedule_id", scheduleIds);
  if (error) {
    if (isMissing(error)) {
      return { emergencies: [], supported: false };
    }
    throw new Error(error.message);
  }
  return { emergencies: ((data ?? []) as unknown as Row[]).map(toEmergency), supported: true };
}

/** 突発対応を始める（既にあればその id。元の予定は変更しない） */
export async function startScheduleEmergency(scheduleId: string): Promise<string> {
  const { data, error } = await createBrowserSupabaseClient().rpc(START_RPC, {
    p_schedule_id: scheduleId,
  });
  if (error) {
    throw toError(error);
  }
  if (typeof data !== "string" || !data) {
    throw new Error("突発対応を始められませんでした。もう一度お試しください。");
  }
  return data;
}

/** 突発対応の内容と担当者を保存する */
export async function saveScheduleEmergency(id: string, input: ScheduleEmergencyInput): Promise<void> {
  const { member_ids: memberIds, ...data } = input;
  const { error } = await createBrowserSupabaseClient().rpc(SAVE_RPC, {
    p_id: id,
    p_data: data,
    p_member_ids: memberIds,
  });
  if (error) {
    throw toError(error);
  }
}

/** 突発対応先からの帰社 / 取り消し */
export async function setScheduleEmergencyReturned(id: string, returned: boolean): Promise<void> {
  const { error } = await createBrowserSupabaseClient().rpc(RETURNED_RPC, {
    p_id: id,
    p_returned: returned,
  });
  if (error) {
    throw toError(error);
  }
}

/** 突発対応を取り消す（突発対応の行だけ削除。元の予定は変更しない） */
export async function cancelScheduleEmergency(id: string): Promise<void> {
  const { error } = await createBrowserSupabaseClient().rpc(CANCEL_RPC, { p_id: id });
  if (error) {
    throw toError(error);
  }
}
