import { bffError, bffGuard, bffJson, isIsoDate, isMissingDbObject } from "@/lib/bff/guard";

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

  const loadSchedules = (columns: string) =>
    guard.supabase
      .from("schedules")
      .select(columns)
      .gte("schedule_date", from)
      .lte("schedule_date", to)
      .order("id", { ascending: true });

  let schedules = await loadSchedules(
    "id,updated_at,returned_at,case_owner,series_id,series_index,series_length,schedule_assignments(member_id)"
  );
  if (schedules.error) {
    schedules = await loadSchedules("id,updated_at,returned_at,schedule_assignments(member_id)");
  }

  if (schedules.error) {
    return bffError(schedules.error.message, 500, { code: schedules.error.code });
  }

  const rows = (schedules.data ?? []) as unknown as {
    id: string;
    updated_at: string;
    returned_at: string | null;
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

  const [members, offsInitial, notes, emergencies] = await Promise.all([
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
          .select(
            "id,schedule_id,updated_at,returned_at,customer_name,site_name,equipment_name,inspection_type,notes,schedule_emergency_assignments(member_id)"
          )
          .in("schedule_id", ids)
          .order("id", { ascending: true }),
  ]);

  let offs = offsInitial;
  if (offs.error && (offs.error.message.includes("period") || offs.error.code === "42703" || offs.error.code === "PGRST204")) {
    offs = await loadOffs("id,request_date,member_id,created_at");
  }

  const optionalError = [members.error, offs.error, notes.error, emergencies.error].find(
    (error) => error && !isMissingDbObject(error)
  );
  if (optionalError) {
    return bffError(optionalError.message, 500, { code: optionalError.code });
  }

  const payload = JSON.stringify({
    schedules: rows.map((row) => ({
      id: row.id,
      updated_at: row.updated_at,
      returned_at: row.returned_at,
      case_owner: row.case_owner ?? null,
      series_id: row.series_id ?? null,
      series_index: row.series_index ?? null,
      series_length: row.series_length ?? null,
      members: (row.schedule_assignments ?? []).map((item) => item.member_id).sort(),
    })),
    members: members.error ? [] : members.data ?? [],
    offs: offs.error ? [] : offs.data ?? [],
    notes: notes.error ? [] : notes.data ?? [],
    emergencies: emergencies.error ? [] : emergencies.data ?? [],
  });

  return bffJson({ revision: hashText(payload) });
}
