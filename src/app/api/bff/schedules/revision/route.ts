import { bffError, bffGuard, bffJson, isIsoDate, isMissingDbObject } from "@/lib/bff/guard";
import { isMissingFactoryWorkColumn } from "@/lib/schedule/factory-work";
import { isMissingMarkColumn } from "@/lib/supabase/schedule-series";

function hashText(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(16)}:${text.length}`;
}

/** 表示中の期間について、予定の変更有無だけを返す。認証済み端末のみ。 */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!isIsoDate(from) || !isIsoDate(to)) {
    return bffError("from / to は YYYY-MM-DD で指定してください。", 400);
  }

  const loadSchedules = (columns: string, hideDeleted: boolean) => {
    let next = guard.supabase
      .from("schedules")
      .select(columns)
      .gte("schedule_date", from)
      .lte("schedule_date", to)
      .order("id", { ascending: true });
    if (hideDeleted) next = next.is("deleted_at", null);
    return next;
  };

  let hideDeleted = true;
  let schedules = await loadSchedules(
    "id,updated_at,returned_at,is_factory_work,case_owner,series_id,series_index,series_length,is_remaining,sales_completed,sales_none,schedule_changed,schedule_changed_reason,visit_kind,schedule_assignments(member_id)",
    hideDeleted
  );
  if (schedules.error && (schedules.error.message ?? "").includes("deleted_at")) {
    hideDeleted = false;
    schedules = await loadSchedules(
      "id,updated_at,returned_at,is_factory_work,case_owner,series_id,series_index,series_length,is_remaining,sales_completed,sales_none,schedule_changed,schedule_changed_reason,visit_kind,schedule_assignments(member_id)",
      hideDeleted
    );
  }
  if (
    schedules.error &&
    ((schedules.error.message ?? "").includes("schedule_changed_reason") ||
      (schedules.error.message ?? "").includes("visit_kind"))
  ) {
    schedules = await loadSchedules(
      "id,updated_at,returned_at,is_factory_work,case_owner,series_id,series_index,series_length,is_remaining,sales_completed,sales_none,schedule_changed,schedule_assignments(member_id)",
      hideDeleted
    );
  }
  if (schedules.error && (schedules.error.message ?? "").includes("schedule_changed")) {
    schedules = await loadSchedules(
      "id,updated_at,returned_at,is_factory_work,case_owner,series_id,series_index,series_length,is_remaining,sales_completed,sales_none,schedule_assignments(member_id)",
      hideDeleted
    );
  }
  if (schedules.error && (schedules.error.message ?? "").includes("sales_none")) {
    schedules = await loadSchedules(
      "id,updated_at,returned_at,is_factory_work,case_owner,series_id,series_index,series_length,is_remaining,sales_completed,schedule_assignments(member_id)",
      hideDeleted
    );
  }
  if (schedules.error && isMissingMarkColumn(schedules.error)) {
    schedules = await loadSchedules(
      "id,updated_at,returned_at,is_factory_work,case_owner,series_id,series_index,series_length,schedule_assignments(member_id)",
      hideDeleted
    );
  }
  if (schedules.error && isMissingFactoryWorkColumn(schedules.error)) {
    schedules = await loadSchedules(
      "id,updated_at,returned_at,case_owner,series_id,series_index,series_length,schedule_assignments(member_id)",
      hideDeleted
    );
  }
  if (schedules.error) {
    schedules = await loadSchedules(
      "id,updated_at,returned_at,schedule_assignments(member_id)",
      hideDeleted
    );
  }

  if (schedules.error) {
    return bffError(schedules.error.message, 500, { code: schedules.error.code });
  }

  const rows = (schedules.data ?? []) as unknown as {
    id: string;
    updated_at: string;
    returned_at: string | null;
    is_factory_work?: boolean | null;
    is_remaining?: boolean | null;
    sales_completed?: boolean | null;
    sales_none?: boolean | null;
    schedule_changed?: boolean | null;
    schedule_changed_reason?: string | null;
    visit_kind?: string | null;
    case_owner?: string | null;
    series_id?: string | null;
    series_index?: number | null;
    series_length?: number | null;
    schedule_assignments: { member_id: string }[] | null;
  }[];
  const ids = rows.map((row) => row.id);

  const loadOffs = (columns: string) =>
    guard.supabase
      .from("schedule_day_off_requests")
      .select(columns)
      .gte("request_date", from)
      .lte("request_date", to)
      .order("id", { ascending: true });

  const emergencySelect036 =
    "id,schedule_id,updated_at,returned_at,started_at,received_at,status,customer_name,site_name,equipment_name,inspection_type,notes,schedule_emergency_assignments(member_id)";
  const emergencySelect023 =
    "id,schedule_id,updated_at,returned_at,customer_name,site_name,equipment_name,inspection_type,notes,schedule_emergency_assignments(member_id)";

  const [members, offsInitial, notes, emergenciesOnDay, emergenciesBoard] = await Promise.all([
    guard.supabase
      .from("schedule_members")
      .select("id,name,display_order,is_active,updated_at")
      .order("id", { ascending: true }),
    loadOffs("id,request_date,member_id,created_at,period"),
    guard.supabase
      .from("schedule_day_notes")
      .select("note_date,note,updated_at")
      .gte("note_date", from)
      .lte("note_date", to)
      .order("note_date", { ascending: true }),
    ids.length === 0
      ? Promise.resolve({ data: [], error: null })
      : guard.supabase
          .from("schedule_emergencies")
          .select(emergencySelect036)
          .in("schedule_id", ids)
          .order("id", { ascending: true }),
    // 繰り越し／表示日の開始・帰社（土台が期間外でも 30 秒更新に載せる）
    guard.supabase
      .from("schedule_emergencies")
      .select(emergencySelect036)
      .order("id", { ascending: true })
      .limit(800),
  ]);

  let offs = offsInitial;
  if (offs.error && (offs.error.message.includes("period") || offs.error.code === "42703" || offs.error.code === "PGRST204")) {
    offs = await loadOffs("id,request_date,member_id,created_at");
  }

  type EmergencyRevRow = {
    id: string;
    schedule_id: string;
    updated_at: string;
    returned_at: string | null;
    started_at?: string | null;
    received_at?: string | null;
    status?: string | null;
    customer_name: string;
    site_name: string;
    equipment_name: string;
    inspection_type: string;
    notes: string;
    schedule_emergency_assignments: { member_id: string }[] | null;
  };
  type EmergencyQuery = {
    data: EmergencyRevRow[] | null;
    error: { message: string; code?: string } | null;
  };
  let emergencies: EmergencyQuery = emergenciesOnDay as EmergencyQuery;
  if (emergencies.error && isMissingDbObject(emergencies.error)) {
    emergencies =
      ids.length === 0
        ? { data: [], error: null }
        : ((await guard.supabase
            .from("schedule_emergencies")
            .select(emergencySelect023)
            .in("schedule_id", ids)
            .order("id", { ascending: true })) as EmergencyQuery);
  }

  const jstDateKey = (iso: string | null | undefined): string | null => {
    if (!iso) return null;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const y = get("year");
    const m = get("month");
    const d = get("day");
    if (!y || !m || !d) return null;
    return `${y}-${m}-${d}`;
  };

  const emergencyById = new Map<string, EmergencyRevRow>();
  for (const row of (emergencies.error ? [] : emergencies.data ?? []) as EmergencyRevRow[]) {
    emergencyById.set(row.id, row);
  }

  // board extras: from==to の今日の配置向け（期間表示でも from を基準）
  const boardDate = from;
  if (!emergenciesBoard.error && emergenciesBoard.data) {
    for (const row of emergenciesBoard.data as EmergencyRevRow[]) {
      if (ids.includes(row.schedule_id)) continue;
      const receivedKey = jstDateKey(row.received_at || row.updated_at);
      const startedKey = jstDateKey(row.started_at);
      const returnedKey = jstDateKey(row.returned_at);
      const pendingCarry =
        row.status === "not_started" &&
        !row.returned_at &&
        Boolean(receivedKey && receivedKey < boardDate);
      const activeOnBoard = startedKey === boardDate || returnedKey === boardDate;
      if (pendingCarry || activeOnBoard) {
        emergencyById.set(row.id, row);
      }
    }
  }

  const lanes = await guard.supabase
    .from("schedule_month_lanes")
    .select("schedule_id,series_id,lane,updated_at")
    .order("id", { ascending: true });

  const optionalError = [
    members.error,
    offs.error,
    notes.error,
    emergencies.error,
    emergenciesBoard.error && !isMissingDbObject(emergenciesBoard.error)
      ? emergenciesBoard.error
      : null,
    lanes.error && !isMissingDbObject(lanes.error) ? lanes.error : null,
  ].find((error) => error && !isMissingDbObject(error));
  if (optionalError) {
    return bffError(optionalError.message, 500, { code: optionalError.code });
  }

  const emergencyRows = [...emergencyById.values()].sort((a, b) => a.id.localeCompare(b.id));

  const payload = JSON.stringify({
    schedules: rows.map((row) => ({
      id: row.id,
      updated_at: row.updated_at,
      returned_at: row.returned_at,
      is_factory_work: Boolean(row.is_factory_work),
      is_remaining: Boolean(row.is_remaining),
      sales_completed: Boolean(row.sales_completed),
      sales_none: Boolean(row.sales_none) && !row.sales_completed,
      schedule_changed: Boolean(row.schedule_changed),
      schedule_changed_reason: String(row.schedule_changed_reason ?? ""),
      visit_kind: row.visit_kind === "delivery" || row.visit_kind === "patrol" ? row.visit_kind : "customer",
      case_owner: row.case_owner ?? null,
      series_id: row.series_id ?? null,
      series_index: row.series_index ?? null,
      series_length: row.series_length ?? null,
      members: (row.schedule_assignments ?? []).map((item) => item.member_id).sort(),
    })),
    members: members.error ? [] : members.data ?? [],
    offs: offs.error ? [] : offs.data ?? [],
    notes: notes.error ? [] : notes.data ?? [],
    lanes: lanes.error ? [] : lanes.data ?? [],
    emergencies: emergencyRows.map((row) => ({
      id: row.id,
      schedule_id: row.schedule_id,
      updated_at: row.updated_at,
      returned_at: row.returned_at,
      started_at: row.started_at ?? null,
      received_at: row.received_at ?? null,
      status: row.status ?? null,
      customer_name: row.customer_name,
      site_name: row.site_name,
      equipment_name: row.equipment_name,
      inspection_type: row.inspection_type,
      notes: row.notes,
      members: (row.schedule_emergency_assignments ?? []).map((item) => item.member_id).sort(),
    })),
  });

  return bffJson({ revision: hashText(payload) });
}
