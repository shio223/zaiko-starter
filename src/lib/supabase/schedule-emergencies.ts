/**
 * 突発対応（023）— BFF 経由
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type { ScheduleEmergency, ScheduleEmergencyInput } from "@/lib/types/schedule";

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

export type EmergencyFetchResult = {
  emergencies: ScheduleEmergency[];
  /** false = 023 が未適用（突発対応は使えない） */
  supported: boolean;
};

const inflightEmergencies = new Map<string, Promise<EmergencyFetchResult>>();

/** 指定した予定に紐付く突発対応を取得する */
export async function fetchEmergenciesForSchedules(scheduleIds: string[]): Promise<EmergencyFetchResult> {
  if (scheduleIds.length === 0) {
    return { emergencies: [], supported: true };
  }
  const key = scheduleIds.join(",");
  const pending = inflightEmergencies.get(key);
  if (pending) {
    return pending;
  }
  const request = (async () => {
    const params = new URLSearchParams({ scheduleIds: key });
    const res = await authedFetch(`/api/bff/schedule-emergencies?${params}`);
    const body = await readJson<EmergencyFetchResult>(res);
    if (!res.ok) {
      if (isMissingStatus(res.status, body.code, body.error)) {
        return { emergencies: [], supported: false };
      }
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return {
      emergencies: body.emergencies ?? [],
      supported: body.supported !== false,
    };
  })().finally(() => {
    inflightEmergencies.delete(key);
  });
  inflightEmergencies.set(key, request);
  return request;
}

/** 突発対応を始める（既にあればその id。元の予定は変更しない） */
export async function startScheduleEmergency(scheduleId: string): Promise<string> {
  const res = await authedFetch("/api/bff/schedule-emergencies", {
    method: "POST",
    body: JSON.stringify({ action: "start", scheduleId }),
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
    throw new Error("突発対応を始められませんでした。もう一度お試しください。");
  }
  return body.id;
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
