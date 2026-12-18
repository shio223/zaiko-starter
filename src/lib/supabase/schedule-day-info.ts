/**
 * 休み希望・日付ごとの備考（024）— BFF 経由
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type { FixedOffException, FixedOffRule } from "@/lib/schedule/fixed-off";
import type { DayOffRequest, ScheduleDayNote } from "@/lib/types/schedule";

export const DAY_INFO_MISSING_MESSAGE =
  "休み希望・日付ごとの備考の保存先がまだ作成されていません。supabase/migrations/024_schedule_day_info.sql を Supabase に適用してください。";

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

export type DayInfoFetchResult = {
  dayOffRequests: DayOffRequest[];
  dayNotes: ScheduleDayNote[];
  /** false = 024 が未適用（休み希望・日付ごとの備考は使えない） */
  supported: boolean;
  fixedOffs: FixedOffRule[];
  fixedOffExceptions: FixedOffException[];
  /** false = 047 が未適用（固定休曜日は使えない） */
  fixedOffSupported: boolean;
};

async function readJson<T>(res: Response): Promise<T & { error?: string; code?: string }> {
  return (await res.json()) as T & { error?: string; code?: string };
}

const inflightDayInfo = new Map<string, Promise<DayInfoFetchResult>>();

/** 期間内（両端含む）の休み希望と日付ごとの備考を取得する */
export async function fetchDayInfoInRange(fromDate: string, toDate: string): Promise<DayInfoFetchResult> {
  const key = `${fromDate}:${toDate}`;
  const pending = inflightDayInfo.get(key);
  if (pending) {
    return pending;
  }
  const request = (async () => {
    const params = new URLSearchParams({ from: fromDate, to: toDate });
    const res = await authedFetch(`/api/bff/schedule-day-info?${params}`);
    const body = await readJson<DayInfoFetchResult>(res);
    if (!res.ok) {
      if (isMissingStatus(res.status, body.code, body.error)) {
        return {
          dayOffRequests: [],
          dayNotes: [],
          supported: false,
          fixedOffs: [],
          fixedOffExceptions: [],
          fixedOffSupported: false,
        };
      }
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return {
      dayOffRequests: body.dayOffRequests ?? [],
      dayNotes: body.dayNotes ?? [],
      supported: body.supported !== false,
      fixedOffs: body.fixedOffs ?? [],
      fixedOffExceptions: body.fixedOffExceptions ?? [],
      fixedOffSupported: body.fixedOffSupported !== false,
    };
  })().finally(() => {
    inflightDayInfo.delete(key);
  });
  inflightDayInfo.set(key, request);
  return request;
}

/** その日の休み希望者を全員分保存する（空 = その日の休み希望をすべて削除。予定は変更しない） */
export async function saveDayOffRequests(
  date: string,
  memberIds: string[],
  periods?: Record<string, string>
): Promise<void> {
  const res = await authedFetch("/api/bff/schedule-day-info", {
    method: "POST",
    body: JSON.stringify({ action: "save-day-off", date, memberIds, periods }),
  });
  const body = await readJson<{ ok?: boolean }>(res);
  if (!res.ok) {
    throw new Error(
      isMissingStatus(res.status, body.code, body.error)
        ? DAY_INFO_MISSING_MESSAGE
        : (body.error ?? `HTTP ${res.status}`)
    );
  }
}

/** 社員IDの固定休曜日を保存する。曜日が空なら解除する。予定は変更しない */
export async function saveMemberFixedOff(
  memberId: string,
  offWeekdays: number[],
  effectiveFrom: string | null
): Promise<void> {
  const res = await authedFetch("/api/bff/schedule-day-info", {
    method: "POST",
    body: JSON.stringify({
      action: "save-fixed-off",
      memberId,
      offWeekdays,
      effectiveFrom,
    }),
  });
  const body = await readJson<{ ok?: boolean }>(res);
  if (!res.ok) {
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
}

/** 固定休みの日を臨時出勤にする、またはその解除を戻す。予定は変更しない */
export async function setFixedOffWorkday(
  memberId: string,
  date: string,
  working: boolean
): Promise<void> {
  const res = await authedFetch("/api/bff/schedule-day-info", {
    method: "POST",
    body: JSON.stringify({
      action: "set-fixed-off-workday",
      memberId,
      date,
      working,
    }),
  });
  const body = await readJson<{ ok?: boolean }>(res);
  if (!res.ok) {
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
}

/** その日の共通備考を保存する（空白だけ = 削除） */
export async function saveScheduleDayNote(date: string, note: string): Promise<void> {
  const res = await authedFetch("/api/bff/schedule-day-info", {
    method: "POST",
    body: JSON.stringify({ action: "save-day-note", date, note }),
  });
  const body = await readJson<{ ok?: boolean }>(res);
  if (!res.ok) {
    throw new Error(
      isMissingStatus(res.status, body.code, body.error)
        ? DAY_INFO_MISSING_MESSAGE
        : (body.error ?? `HTTP ${res.status}`)
    );
  }
}
