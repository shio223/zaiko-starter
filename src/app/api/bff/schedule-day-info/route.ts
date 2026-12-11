import {
  bffDbError,
  bffError,
  bffGuard,
  bffJson,
  isIsoDate,
  isMissingDbObject,
  isUuid,
  readJsonBody,
} from "@/lib/bff/guard";

const OFF_SELECT = "id,request_date,member_id,created_at,created_by,period";
const OFF_SELECT_LEGACY = "id,request_date,member_id,created_at,created_by";
const NOTE_SELECT = "note_date,note,updated_at";

/** 期間内の休み希望・日付ごとの備考（024 未適用なら supported:false） */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!isIsoDate(from) || !isIsoDate(to)) {
    return bffError("from / to は YYYY-MM-DD で指定してください。", 400);
  }

  const loadOffs = (columns: string) =>
    guard.supabase
      .from("schedule_day_off_requests")
      .select(columns)
      .gte("request_date", from)
      .lte("request_date", to)
      .order("request_date", { ascending: true });

  let off = await loadOffs(OFF_SELECT);
  if (off.error && (off.error.message.includes("period") || off.error.code === "42703" || off.error.code === "PGRST204")) {
    off = await loadOffs(OFF_SELECT_LEGACY);
  }

  const [note] = await Promise.all([
    guard.supabase
      .from("schedule_day_notes")
      .select(NOTE_SELECT)
      .gte("note_date", from)
      .lte("note_date", to)
      .order("note_date", { ascending: true }),
  ]);

  for (const error of [off.error, note.error]) {
    if (error) {
      if (isMissingDbObject(error)) {
        return bffJson({ dayOffRequests: [], dayNotes: [], supported: false });
      }
      return bffError(error.message, 500, { code: error.code });
    }
  }

  return bffJson({
    dayOffRequests: off.data ?? [],
    dayNotes: note.data ?? [],
    supported: true,
  });
}

/**
 * 更新系（action で固定の RPC にだけ振り分ける）
 * - save-day-off: { date, memberIds }  その日の休み希望者を全員分保存（空 = 全削除）
 * - save-day-note: { date, note }      その日の共通備考を保存（空白だけ = 削除）
 */
export async function POST(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const body = await readJsonBody<{
    action?: string;
    date?: string;
    memberIds?: string[];
    periods?: Record<string, string>;
    note?: string;
  }>(request);
  if (!body) return bffError("リクエスト形式が不正です。", 400);
  if (!isIsoDate(body.date)) return bffError("日付を確認してください。", 400);

  if (body.action === "save-day-off") {
    if (
      !Array.isArray(body.memberIds) ||
      body.memberIds.length > 500 ||
      !body.memberIds.every(isUuid)
    ) {
      return bffError("入力内容を確認してください。", 400);
    }
    const periods = body.memberIds.map((id) => {
      const value = body.periods?.[id];
      return value === "am" || value === "pm" || value === "all_day" ? value : "all_day";
    });
    const withPeriod = await guard.supabase.rpc("save_day_off_requests_with_period", {
      p_date: body.date,
      p_member_ids: body.memberIds,
      p_periods: periods,
    });
    if (!withPeriod.error) return bffJson({ ok: true });
    if (!isMissingDbObject(withPeriod.error) && withPeriod.error.code !== "PGRST202") {
      return bffDbError(withPeriod.error);
    }
    if (periods.some((period) => period !== "all_day")) {
      return bffError("休み希望の時間帯を保存する準備がまだできていません。", 503);
    }
    const { error } = await guard.supabase.rpc("save_day_off_requests", {
      p_date: body.date,
      p_member_ids: body.memberIds,
    });
    if (error) return bffDbError(error);
    return bffJson({ ok: true });
  }

  if (body.action === "save-day-note") {
    if (typeof body.note !== "string" || body.note.length > 5000) {
      return bffError("入力内容を確認してください。", 400);
    }
    const { error } = await guard.supabase.rpc("save_schedule_day_note", {
      p_date: body.date,
      p_note: body.note,
    });
    if (error) return bffDbError(error);
    return bffJson({ ok: true });
  }

  return bffError("不明な操作です。", 400);
}
