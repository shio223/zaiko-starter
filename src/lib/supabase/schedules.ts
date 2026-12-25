/**
 * Supabase スケジュール管理テーブル操作
 *
 * 読み取り・主要更新は BFF 経由（端末認証／既存ログインをサーバーで検証）。
 * 一部の補助プローブは移行期間のためブラウザクライアントを残す。
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type {
  Schedule,
  ScheduleInput,
  ScheduleMember,
} from "@/lib/types/schedule";

export const SCHEDULE_TABLES_MISSING_MESSAGE =
  "スケジュール用のテーブルがまだ作成されていません。supabase/migrations/016_create_schedules.sql を Supabase に適用してください。";

export const ENTRY_TYPE_MISSING_MESSAGE =
  "この予定区分を保存できませんでした。supabase/migrations/024_schedule_day_info.sql または 027_schedule_entry_type_other.sql を Supabase に適用してください。";

export type ScheduleSaveError = Error & {
  code?: string;
  savedDates?: string[];
  failedDate?: string;
  /** 複数日の途中失敗時に残ったシリーズ側の id（再試行で重複登録を避ける） */
  partialId?: string;
};

function toScheduleError(error: {
  message: string;
  code?: string;
  savedDates?: string[];
  failedDate?: string;
  id?: string;
}): ScheduleSaveError {
  // 024/027 の適用前は、新しい予定区分が制約で拒否される
  if (
    error.code === "23514" &&
    (error.message.includes("schedules_entry_type_check") ||
      error.message.includes("schedules_other_title_required"))
  ) {
    return new Error(ENTRY_TYPE_MISSING_MESSAGE);
  }
  const missing =
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.message.includes("does not exist") ||
    error.message.includes("Could not find");
  const err = new Error(
    missing ? SCHEDULE_TABLES_MISSING_MESSAGE : error.message
  ) as ScheduleSaveError;
  err.code = error.code;
  if (Array.isArray(error.savedDates)) err.savedDates = error.savedDates;
  if (typeof error.failedDate === "string") err.failedDate = error.failedDate;
  if (typeof error.id === "string") err.partialId = error.id;
  return err;
}

type ScheduleRow = Omit<
  Schedule,
  | "member_ids"
  | "start_time"
  | "end_time"
  | "red_note"
  | "is_tentative"
  | "series_id"
  | "series_start"
  | "series_end"
  | "series_index"
  | "series_length"
  | "case_owner"
  | "equipment_name_2"
  | "inspection_type_2"
  | "equipment2_member_ids"
  | "equipment_units"
  | "is_factory_work"
  | "is_remaining"
  | "sales_completed"
  | "sales_none"
  | "schedule_changed"
  | "schedule_changed_reason"
  | "visit_kind"
> & {
  start_time: string | null;
  end_time: string | null;
  red_note?: string | null;
  is_tentative?: boolean | null;
  is_remaining?: boolean | null;
  sales_completed?: boolean | null;
  sales_none?: boolean | null;
  schedule_changed?: boolean | null;
  schedule_changed_reason?: string | null;
  visit_kind?: string | null;
  series_id?: string | null;
  series_start?: string | null;
  series_end?: string | null;
  series_index?: number | null;
  series_length?: number | null;
  case_owner?: string | null;
  equipment_name_2?: string | null;
  inspection_type_2?: string | null;
  equipment2_member_ids?: string[] | null;
  equipment_units?: Array<{
    unit_index?: number;
    equipment_name?: string;
    machine_number?: string | null;
    facility_name?: string | null;
    inspection_type?: string;
    member_ids?: string[] | null;
    machine_key?: string | null;
    schedule_changed?: boolean | null;
    schedule_changed_reason?: string | null;
  }> | null;
  is_factory_work?: boolean | null;
  schedule_assignments: { member_id: string }[] | null;
};

// ------------------------------------------------------------
// 赤文字メモ（022）の有無
//
// 022 を適用する前は schedules.red_note が無いため、赤文字メモは従来どおり備考の先頭に入れて保存する。
// ------------------------------------------------------------

let redNoteColumn: boolean | null = null;
let redNoteProbe: Promise<boolean> | null = null;

/** 赤文字メモ（schedules.red_note）を保存できるか。022 適用前は false */
export async function isRedNoteSupported(): Promise<boolean> {
  if (redNoteColumn !== null) {
    return redNoteColumn;
  }
  if (!redNoteProbe) {
    redNoteProbe = (async () => {
      const res = await authedFetch("/api/bff/schedules/capabilities");
      const body = (await res.json()) as { redNoteSupported?: boolean; error?: string };
      if (!res.ok) {
        redNoteProbe = null;
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      redNoteColumn = Boolean(body.redNoteSupported);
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
  const {
    schedule_assignments: assignments,
    red_note: redNote,
    is_tentative: tentative,
    series_id: seriesId,
    series_start: seriesStart,
    series_end: seriesEnd,
    series_index: seriesIndex,
    series_length: seriesLength,
    case_owner: caseOwner,
    equipment_name_2: equipmentName2,
    inspection_type_2: inspectionType2,
    equipment2_member_ids: equipment2MemberIds,
    equipment_units: equipmentUnitsRaw,
    is_factory_work: factoryWork,
    is_remaining: remaining,
    sales_completed: salesCompleted,
    sales_none: salesNone,
    schedule_changed: scheduleChanged,
    schedule_changed_reason: scheduleChangedReason,
    visit_kind: visitKind,
    ...rest
  } = row;
  const equipment_units = Array.isArray(equipmentUnitsRaw)
    ? equipmentUnitsRaw.map((unit, index) => ({
        unit_index: Number(unit.unit_index ?? index + 1),
        equipment_name: String(unit.equipment_name ?? ""),
        machine_number: String(unit.machine_number ?? ""),
        facility_name: String(unit.facility_name ?? ""),
        inspection_type: String(unit.inspection_type ?? ""),
        member_ids: Array.isArray(unit.member_ids)
          ? unit.member_ids.filter((id): id is string => typeof id === "string" && Boolean(id))
          : [],
        ...(typeof unit.machine_key === "string" && unit.machine_key
          ? { machine_key: unit.machine_key }
          : {}),
        schedule_changed: Boolean(unit.schedule_changed),
        schedule_changed_reason: String(unit.schedule_changed_reason ?? ""),
      }))
    : [];
  return {
    ...rest,
    red_note: redNote ?? "",
    is_tentative: Boolean(tentative),
    is_remaining: Boolean(remaining),
    sales_completed: Boolean(salesCompleted),
    sales_none: Boolean(salesNone) && !salesCompleted,
    schedule_changed: Boolean(scheduleChanged),
    schedule_changed_reason: String(scheduleChangedReason ?? ""),
    visit_kind: visitKind === "delivery" || visitKind === "patrol" ? visitKind : "customer",
    series_id: seriesId ?? null,
    series_start: seriesStart ?? null,
    series_end: seriesEnd ?? null,
    series_index: seriesIndex ?? null,
    series_length: seriesLength ?? null,
    case_owner: caseOwner ?? null,
    equipment_name_2: equipmentName2 ?? "",
    inspection_type_2: inspectionType2 ?? "",
    equipment2_member_ids: Array.isArray(equipment2MemberIds) ? equipment2MemberIds : [],
    equipment_units,
    is_factory_work: Boolean(factoryWork),
    start_time: toHourMinute(row.start_time),
    end_time: toHourMinute(row.end_time),
    member_ids: (assignments ?? []).map((a) => a.member_id),
  };
}

const inflightSchedules = new Map<string, Promise<Schedule[]>>();
let inflightMembers: Promise<ScheduleMember[]> | null = null;
/** 社員マスタは画面遷移で変わりにくいので短時間再利用（最新性は silent 以外で再取得） */
const MEMBERS_TTL_MS = 60_000;
let membersCache: { at: number; data: ScheduleMember[] } | null = null;

// ------------------------------------------------------------
// 社員マスタ
// ------------------------------------------------------------

async function readBffJson<T>(res: Response): Promise<T> {
  const data = (await res.json()) as T & {
    error?: string;
    code?: string;
    savedDates?: string[];
    failedDate?: string;
    id?: string;
  };
  if (!res.ok) {
    throw toScheduleError({
      message: typeof data.error === "string" ? data.error : `HTTP ${res.status}`,
      code: data.code,
      savedDates: data.savedDates,
      failedDate: data.failedDate,
      id: data.id,
    });
  }
  return data;
}

/** 表示順で取得（非表示の人も含む。過去の予定に名前を出すため） */
export async function fetchScheduleMembers(options?: {
  /** true のとき TTL 内のキャッシュを使う（自動更新・再遷移向け） */
  allowCache?: boolean;
}): Promise<ScheduleMember[]> {
  const allowCache = options?.allowCache !== false;
  if (allowCache && membersCache && Date.now() - membersCache.at < MEMBERS_TTL_MS) {
    return membersCache.data;
  }
  if (inflightMembers) {
    return inflightMembers;
  }
  inflightMembers = (async () => {
    const res = await authedFetch("/api/bff/schedule-members");
    const body = await readBffJson<{ data: ScheduleMember[] }>(res);
    const data = body.data ?? [];
    membersCache = { at: Date.now(), data };
    return data;
  })().finally(() => {
    inflightMembers = null;
  });
  return inflightMembers;
}

/** 社員マスタを書き換えたあとに呼ぶ（次の取得で最新を取る） */
export function invalidateScheduleMembersCache(): void {
  membersCache = null;
}

export async function createScheduleMember(
  name: string,
  displayOrder: number
): Promise<ScheduleMember> {
  const res = await authedFetch("/api/bff/schedule-members", {
    method: "POST",
    body: JSON.stringify({ name: name.trim(), display_order: displayOrder }),
  });
  const body = await readBffJson<{ data: ScheduleMember }>(res);
  invalidateScheduleMembersCache();
  return body.data;
}

export async function updateScheduleMember(
  id: string,
  patch: Partial<Pick<ScheduleMember, "name" | "display_order" | "is_active">>
): Promise<void> {
  const payload = patch.name === undefined ? patch : { ...patch, name: patch.name.trim() };
  const res = await authedFetch(`/api/bff/schedule-members/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  await readBffJson<{ ok: boolean }>(res);
  invalidateScheduleMembersCache();
}

// ------------------------------------------------------------
// 予定
// ------------------------------------------------------------

/** 期間内（両端含む）の予定を担当者IDつきで取得 */
export async function fetchSchedulesInRange(
  fromDate: string,
  toDate: string
): Promise<Schedule[]> {
  const key = `${fromDate}:${toDate}`;
  const pending = inflightSchedules.get(key);
  if (pending) {
    return pending;
  }
  const request = (async () => {
    const params = new URLSearchParams({ from: fromDate, to: toDate });
    const res = await authedFetch(`/api/bff/schedules?${params}`);
    const body = await readBffJson<{ data: ScheduleRow[] }>(res);
    if (redNoteColumn === null) {
      redNoteColumn = true;
    }
    return (body.data ?? []).map(toSchedule);
  })().finally(() => {
    inflightSchedules.delete(key);
  });
  inflightSchedules.set(key, request);
  return request;
}

/** 保存する内容を、DB の対応状況（022 適用の有無）に合わせる */
async function toSchedulePayload(input: ScheduleInput): Promise<Record<string, unknown>> {
  const {
    member_ids: _memberIds,
    red_note: redNote,
    case_owner: _caseOwner,
    equipment_name_2: _equipment2,
    inspection_type_2: _inspection2,
    equipment2_member_ids: _equipment2Members,
    equipment_units: _equipmentUnits,
    include_holiday_dates: _includeHolidays,
    is_remaining: _remaining,
    ...schedule
  } = input;
  void _remaining;
  void _caseOwner;
  void _memberIds;
  void _equipment2;
  void _inspection2;
  void _equipment2Members;
  void _equipmentUnits;
  void _includeHolidays;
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
  id?: string,
  options?: { syncMembersOnly?: boolean }
): Promise<string> {
  const applyUnits = input.equipment_units !== undefined;
  const applyDual = !applyUnits && input.equipment_name_2 !== undefined;
  const res = await authedFetch("/api/bff/schedules/save", {
    method: "POST",
    body: JSON.stringify({
      id: id ?? null,
      schedule: await toSchedulePayload(input),
      memberIds: input.member_ids,
      seriesStart: input.series_start ?? input.schedule_date,
      seriesEnd: input.series_end ?? input.schedule_date,
      isTentative: Boolean(input.is_tentative),
      isRemaining: Boolean(input.is_remaining),
      caseOwner: input.case_owner ?? null,
      applyCaseOwner: input.case_owner !== undefined,
      includeHolidayDates: input.include_holiday_dates ?? [],
      equipmentName2: input.equipment_name_2 ?? "",
      inspectionType2: input.inspection_type_2 ?? "",
      equipment2MemberIds: input.equipment2_member_ids ?? [],
      applyDualEquipment: applyDual,
      equipmentUnits: input.equipment_units ?? [],
      applyEquipmentUnits: applyUnits,
      syncMembersOnly: Boolean(options?.syncMembersOnly),
      applySeries: input.is_tentative !== undefined || input.series_start !== undefined,
    }),
  });
  const body = await readBffJson<{ id: string }>(res);
  return body.id;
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
  const res = await authedFetch("/api/bff/schedules/scanned", {
    method: "POST",
    body: JSON.stringify({
      scanKey,
      schedule: await toSchedulePayload(input),
      memberIds: input.member_ids,
      caseOwner: input.case_owner ?? null,
      applyCaseOwner: input.case_owner !== undefined,
    }),
  });
  const body = (await res.json()) as {
    id?: string;
    created?: boolean;
    serverGuarded?: boolean;
    error?: string;
    code?: string;
    missingFunction?: boolean;
  };

  if (!res.ok) {
    if (body.missingFunction || res.status === 503) {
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
    throw toScheduleError({ message: body.error ?? `HTTP ${res.status}`, code: body.code });
  }

  if (!body.id) {
    throw new Error("予定の登録結果を確認できませんでした。予定一覧を確認してください。");
  }
  return {
    id: body.id,
    created: Boolean(body.created),
    serverGuarded: body.serverGuarded !== false,
  };
}

/**
 * お客様先の予定の帰社状態を設定する（true = 帰社済み / false = 取り消し）。
 * returnedAt を渡すと指定時刻で上書き（編集用）。省略時は未帰社→NOW()、再帰社は既存時刻維持。
 * 予定が無い・お客様先でない場合は例外になる。
 */
export async function setScheduleReturned(
  scheduleId: string,
  returned: boolean,
  returnedAt?: string
): Promise<Pick<Schedule, "id" | "returned_at">> {
  const res = await authedFetch("/api/bff/schedules/returned", {
    method: "POST",
    body: JSON.stringify({
      scheduleId,
      returned,
      ...(returned && returnedAt ? { returnedAt } : {}),
    }),
  });
  const body = await readBffJson<{ data: Pick<Schedule, "id" | "returned_at"> | null }>(res);
  const row = body.data;
  if (!row || row.id !== scheduleId) {
    throw new Error("帰社状態の更新結果を確認できませんでした。");
  }
  return {
    id: row.id,
    returned_at: row.returned_at ?? null,
  };
}

/** その日の訪問予定を工場作業にする / 外す。帰社とは同時にならない。 */
export async function setScheduleFactoryWork(
  scheduleId: string,
  factoryWork: boolean
): Promise<Pick<Schedule, "id" | "returned_at" | "is_factory_work">> {
  const res = await authedFetch("/api/bff/schedules/factory-work", {
    method: "POST",
    body: JSON.stringify({ scheduleId, factoryWork }),
  });
  const body = await readBffJson<{
    data: { id: string; returned_at: string | null; is_factory_work: boolean } | null;
  }>(res);
  const row = body.data;
  if (!row?.id) {
    throw new Error("工場作業の更新結果を確認できませんでした。");
  }
  return {
    id: row.id,
    returned_at: row.returned_at ?? null,
    is_factory_work: Boolean(row.is_factory_work),
  };
}

/** 予定を削除（担当者の関連は ON DELETE CASCADE で消える） */
export async function deleteSchedule(id: string): Promise<void> {
  const res = await authedFetch(`/api/bff/schedules/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await readBffJson<{ ok: boolean }>(res);
}

/** 予定変更フラグと理由だけを切り替える。日付・作業内容・実績は変えない。 */
export async function setScheduleChanged(
  id: string,
  scheduleChanged: boolean,
  reason = "",
  unit?: { machine_key?: string; unit_index?: number }
): Promise<{
  id: string;
  schedule_changed: boolean;
  schedule_changed_reason: string;
  equipment_units?: Array<{
    unit_index: number;
    machine_key?: string;
    schedule_changed?: boolean;
    schedule_changed_reason?: string;
  }>;
}> {
  const res = await authedFetch(`/api/bff/schedules/${encodeURIComponent(id)}/changed`, {
    method: "POST",
    body: JSON.stringify({
      schedule_changed: scheduleChanged,
      schedule_changed_reason: scheduleChanged ? reason : "",
      ...(unit?.machine_key ? { machine_key: unit.machine_key } : {}),
      ...(unit?.unit_index ? { unit_index: unit.unit_index } : {}),
    }),
  });
  const body = await readBffJson<{
    data: {
      id: string;
      schedule_changed: boolean;
      schedule_changed_reason?: string;
      equipment_units?: Array<{
        unit_index: number;
        machine_key?: string;
        schedule_changed?: boolean;
        schedule_changed_reason?: string;
      }>;
    };
  }>(res);
  return {
    id: body.data.id,
    schedule_changed: Boolean(body.data.schedule_changed),
    schedule_changed_reason: String(body.data.schedule_changed_reason ?? ""),
    equipment_units: body.data.equipment_units,
  };
}

export async function moveScheduleUnitToHeldWork(
  id: string,
  machineKey: string,
  changed?: { schedule_changed: boolean; schedule_changed_reason: string }
): Promise<{ heldWorkId: string; scheduleHidden: boolean }> {
  const res = await authedFetch(`/api/bff/schedules/${encodeURIComponent(id)}/move-unit`, {
    method: "POST",
    body: JSON.stringify({
      machine_key: machineKey,
      ...(changed
        ? {
            schedule_changed: changed.schedule_changed,
            schedule_changed_reason: changed.schedule_changed_reason,
          }
        : {}),
    }),
  });
  const body = await readBffJson<{ heldWorkId?: string; scheduleHidden?: boolean; error?: string }>(res);
  return {
    heldWorkId: String(body.heldWorkId ?? ""),
    scheduleHidden: Boolean(body.scheduleHidden),
  };
}
