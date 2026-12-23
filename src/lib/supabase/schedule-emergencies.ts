/**
 * 突発対応（023）— BFF 経由
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type { Schedule, ScheduleEmergency, ScheduleEmergencyInput } from "@/lib/types/schedule";

export const EMERGENCY_MISSING_MESSAGE =
  "突発対応の保存先がまだ作成されていません。supabase/migrations/023_create_schedule_emergencies.sql を Supabase に適用してください。";

function isMissingStatus(status: number, code?: string, message?: string): boolean {
  if (status === 503) return true;
  return (
    code === "42P01" ||
    code === "42883" ||
    code === "PGRST202" ||
    code === "PGRST205" ||
    code === "PGRST200" ||
    Boolean(message?.includes("Could not find")) ||
    Boolean(message?.includes("does not exist"))
  );
}

async function readJson<T>(res: Response): Promise<T & { error?: string; code?: string }> {
  return (await res.json()) as T & { error?: string; code?: string };
}

function toLinkedSchedule(row: Record<string, unknown>): Schedule {
  const assignments = row.schedule_assignments as { member_id: string }[] | null | undefined;
  return {
    id: String(row.id),
    schedule_date: String(row.schedule_date ?? ""),
    entry_type: (row.entry_type as Schedule["entry_type"]) || "visit",
    customer_name: String(row.customer_name ?? ""),
    site_name: String(row.site_name ?? ""),
    equipment_name: String(row.equipment_name ?? ""),
    inspection_type: String(row.inspection_type ?? ""),
    equipment_name_2: String(row.equipment_name_2 ?? ""),
    inspection_type_2: String(row.inspection_type_2 ?? ""),
    equipment2_member_ids: Array.isArray(row.equipment2_member_ids)
      ? (row.equipment2_member_ids as string[])
      : [],
    equipment_units: [],
    start_time: row.start_time ? String(row.start_time).slice(0, 5) : null,
    end_time: row.end_time ? String(row.end_time).slice(0, 5) : null,
    notes: String(row.notes ?? ""),
    red_note: String(row.red_note ?? ""),
    source_type: (row.source_type as Schedule["source_type"]) || "manual",
    source_id: row.source_id == null ? null : String(row.source_id),
    returned_at: row.returned_at == null ? null : String(row.returned_at),
    is_factory_work: Boolean(row.is_factory_work),
    is_tentative: Boolean(row.is_tentative),
    is_remaining: Boolean(row.is_remaining),
    sales_completed: Boolean(row.sales_completed),
    sales_none: Boolean(row.sales_none) && !row.sales_completed,
    series_id: row.series_id == null ? null : String(row.series_id),
    series_start: row.series_start == null ? null : String(row.series_start),
    series_end: row.series_end == null ? null : String(row.series_end),
    series_index: typeof row.series_index === "number" ? row.series_index : null,
    series_length: typeof row.series_length === "number" ? row.series_length : null,
    case_owner: row.case_owner == null ? null : String(row.case_owner),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
    member_ids: (assignments ?? []).map((a) => a.member_id),
  };
}

export type EmergencyFetchResult = {
  emergencies: ScheduleEmergency[];
  /** 繰り越し突発の土台予定（表示用。無い日の画面に載せる） */
  linkedSchedules: Schedule[];
  /** false = 023 が未適用（突発対応は使えない） */
  supported: boolean;
};

const inflightEmergencies = new Map<string, Promise<EmergencyFetchResult>>();

export type FetchEmergenciesOptions = {
  /** YYYY-MM-DD。この日より前に受付の未対応を繰り越し取得 */
  carryOverBefore?: string;
};

/** 指定した予定に紐付く突発対応を取得する（必要なら未対応の繰り越しも含む） */
export async function fetchEmergenciesForSchedules(
  scheduleIds: string[],
  options?: FetchEmergenciesOptions
): Promise<EmergencyFetchResult> {
  const carryOverBefore = options?.carryOverBefore?.trim() || "";
  if (scheduleIds.length === 0 && !carryOverBefore) {
    return { emergencies: [], linkedSchedules: [], supported: true };
  }
  const key = `${scheduleIds.join(",")}|${carryOverBefore}`;
  const pending = inflightEmergencies.get(key);
  if (pending) {
    return pending;
  }
  const request = (async () => {
    const params = new URLSearchParams();
    if (scheduleIds.length > 0) {
      params.set("scheduleIds", scheduleIds.join(","));
    }
    if (carryOverBefore) {
      params.set("carryOverBefore", carryOverBefore);
    }
    const res = await authedFetch(`/api/bff/schedule-emergencies?${params}`);
    const body = await readJson<
      EmergencyFetchResult & { linkedSchedules?: Record<string, unknown>[] }
    >(res);
    if (!res.ok) {
      if (isMissingStatus(res.status, body.code, body.error)) {
        return { emergencies: [], linkedSchedules: [], supported: false };
      }
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    const linkedRaw = body.linkedSchedules ?? [];
    return {
      emergencies: body.emergencies ?? [],
      linkedSchedules: linkedRaw.map((row) =>
        "member_ids" in row && Array.isArray((row as Schedule).member_ids)
          ? (row as unknown as Schedule)
          : toLinkedSchedule(row as Record<string, unknown>)
      ),
      supported: body.supported !== false,
    };
  })().finally(() => {
    inflightEmergencies.delete(key);
  });
  inflightEmergencies.set(key, request);
  return request;
}

async function postEmergencyId(
  payload: Record<string, unknown>,
  failure: string
): Promise<string> {
  const res = await authedFetch("/api/bff/schedule-emergencies", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const body = await readJson<{ id?: string }>(res);
  if (!res.ok) {
    throw new Error(
      isMissingStatus(res.status, body.code, body.error)
        ? EMERGENCY_MISSING_MESSAGE
        : (body.error ?? `HTTP ${res.status}`)
    );
  }
  if (typeof body.id !== "string" || !body.id) {
    throw new Error(failure);
  }
  return body.id;
}

/** 突発対応を始める（既にあればその id。元の予定は変更しない） */
export async function startScheduleEmergency(scheduleId: string): Promise<string> {
  return postEmergencyId(
    { action: "start", scheduleId },
    "突発対応を始められませんでした。もう一度お試しください。"
  );
}

/** ＋その他からの突発（土台予定＋突発を一括作成。036 必須） */
export async function createStandaloneEmergency(
  input: ScheduleEmergencyInput & { schedule_date?: string }
): Promise<string> {
  const { member_ids: memberIds, ...data } = input;
  return postEmergencyId(
    { action: "create_standalone", data, memberIds },
    "突発対応を登録できませんでした。もう一度お試しください。"
  );
}

/** 対応開始（担当≥1。036 必須） */
export async function beginScheduleEmergency(id: string, memberIds: string[]): Promise<string> {
  return postEmergencyId(
    { action: "begin", id, memberIds },
    "対応を開始できませんでした。もう一度お試しください。"
  );
}

/** 対応開始の取消（未対応へ。036 必須） */
export async function unbeginScheduleEmergency(id: string): Promise<string> {
  return postEmergencyId(
    { action: "unbegin", id },
    "対応開始を取り消せませんでした。もう一度お試しください。"
  );
}

/** 突発対応の内容と担当者を保存する */
export async function saveScheduleEmergency(id: string, input: ScheduleEmergencyInput): Promise<void> {
  const { member_ids: memberIds, ...data } = input;
  const res = await authedFetch("/api/bff/schedule-emergencies", {
    method: "POST",
    body: JSON.stringify({ action: "save", id, data, memberIds }),
  });
  const body = await readJson<{ ok?: boolean }>(res);
  if (!res.ok) {
    throw new Error(
      isMissingStatus(res.status, body.code, body.error)
        ? EMERGENCY_MISSING_MESSAGE
        : (body.error ?? `HTTP ${res.status}`)
    );
  }
}

/** 突発対応先からの帰社 / 取り消し。returnedAt 指定時は時刻を上書き */
export async function setScheduleEmergencyReturned(
  id: string,
  returned: boolean,
  returnedAt?: string
): Promise<void> {
  const res = await authedFetch("/api/bff/schedule-emergencies", {
    method: "POST",
    body: JSON.stringify({
      action: "returned",
      id,
      returned,
      ...(returned && returnedAt ? { returnedAt } : {}),
    }),
  });
  const body = await readJson<{ ok?: boolean }>(res);
  if (!res.ok) {
    throw new Error(
      isMissingStatus(res.status, body.code, body.error)
        ? EMERGENCY_MISSING_MESSAGE
        : (body.error ?? `HTTP ${res.status}`)
    );
  }
}

/** 突発対応を取り消す（突発対応の行だけ削除。元の予定は変更しない） */
export async function cancelScheduleEmergency(id: string): Promise<void> {
  const res = await authedFetch("/api/bff/schedule-emergencies", {
    method: "POST",
    body: JSON.stringify({ action: "cancel", id }),
  });
  const body = await readJson<{ ok?: boolean }>(res);
  if (!res.ok) {
    throw new Error(
      isMissingStatus(res.status, body.code, body.error)
        ? EMERGENCY_MISSING_MESSAGE
        : (body.error ?? `HTTP ${res.status}`)
    );
  }
}
