import type { SupabaseClient } from "@supabase/supabase-js";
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
import { auditWrite } from "@/lib/operation-log/hooks";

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
        return bffJson({
          dayOffRequests: [],
          dayNotes: [],
          supported: false,
          fixedOffs: [],
          fixedOffExceptions: [],
          fixedOffSupported: false,
        });
      }
      return bffError(error.message, 500, { code: error.code });
    }
  }

  const fixed = await loadFixedOffs(guard.supabase, from, to);
  if (fixed.error) return bffError(fixed.error.message, 500, { code: fixed.error.code });

  return bffJson({
    dayOffRequests: off.data ?? [],
    dayNotes: note.data ?? [],
    supported: true,
    fixedOffs: fixed.rules,
    fixedOffExceptions: fixed.exceptions,
    fixedOffSupported: fixed.supported,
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
    memberId?: string;
    memberIds?: string[];
    periods?: Record<string, string>;
    note?: string;
    offWeekdays?: number[];
    effectiveFrom?: string;
    working?: boolean;
  }>(request);
  if (!body) return bffError("リクエスト形式が不正です。", 400);

  if (body.action === "save-fixed-off") {
    return saveFixedOff(request, guard.supabase, body);
  }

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
    if (!withPeriod.error) {
      await auditWrite(request, {
        feature: "schedule_month",
        action: "update",
        targetId: body.date,
        targetName: body.date,
        after: { date: body.date, memberIds: body.memberIds, periods },
        summary: "休み希望を保存",
      });
      return bffJson({ ok: true });
    }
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
    await auditWrite(request, {
      feature: "schedule_month",
      action: "update",
      targetId: body.date,
      targetName: body.date,
      after: { date: body.date, memberIds: body.memberIds },
      summary: "休み希望を保存",
    });
    return bffJson({ ok: true });
  }

  if (body.action === "set-fixed-off-workday") {
    return setFixedOffWorkday(request, guard.supabase, body);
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
    await auditWrite(request, {
      feature: "schedule_month",
      action: "update",
      targetId: body.date,
      targetName: body.date,
      after: { date: body.date, note: body.note },
      summary: "日付備考を保存",
    });
    return bffJson({ ok: true });
  }

  return bffError("不明な操作です。", 400);
}

async function loadFixedOffs(supabase: SupabaseClient, from: string, to: string) {
  const rules = await supabase
    .from("schedule_member_fixed_offs")
    .select("member_id,off_weekdays,effective_from");
  if (rules.error) {
    if (isMissingDbObject(rules.error)) {
      return { rules: [], exceptions: [], supported: false };
    }
    return { rules: [], exceptions: [], supported: false, error: rules.error };
  }
  const exceptions = await supabase
    .from("schedule_member_fixed_off_exceptions")
    .select("member_id,work_date")
    .gte("work_date", from)
    .lte("work_date", to);
  if (exceptions.error) {
    if (isMissingDbObject(exceptions.error)) {
      return { rules: [], exceptions: [], supported: false };
    }
    return { rules: [], exceptions: [], supported: false, error: exceptions.error };
  }
  return {
    rules: (rules.data ?? []).map((row) => ({
      member_id: String(row.member_id),
      off_weekdays: Array.isArray(row.off_weekdays)
        ? row.off_weekdays.filter((day): day is number => Number.isInteger(day))
        : [],
      effective_from: String(row.effective_from).slice(0, 10),
    })),
    exceptions: (exceptions.data ?? []).map((row) => ({
      member_id: String(row.member_id),
      work_date: String(row.work_date).slice(0, 10),
    })),
    supported: true,
  };
}

function parseOffWeekdays(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > 7) return null;
  const days: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 6) return null;
    if (!days.includes(item)) days.push(item);
  }
  days.sort((left, right) => left - right);
  return days;
}

async function memberExists(supabase: SupabaseClient, memberId: string) {
  const { data, error } = await supabase
    .from("schedule_members")
    .select("id")
    .eq("id", memberId)
    .maybeSingle();
  if (error) return { ok: false as const, error };
  return { ok: true as const, exists: Boolean(data) };
}

async function saveFixedOff(
  request: Request,
  supabase: SupabaseClient,
  body: { memberId?: string; offWeekdays?: number[]; effectiveFrom?: string }
) {
  if (!body.memberId || !isUuid(body.memberId)) {
    return bffError("社員を確認してください。", 400);
  }
  const weekdays = parseOffWeekdays(body.offWeekdays);
  if (!weekdays) return bffError("固定休曜日を確認してください。", 400);

  const member = await memberExists(supabase, body.memberId);
  if (!member.ok) return bffDbError(member.error);
  if (!member.exists) return bffError("社員が見つかりません。", 404);

  if (weekdays.length === 0) {
    const { error } = await supabase
      .from("schedule_member_fixed_offs")
      .delete()
      .eq("member_id", body.memberId);
    if (error) {
      if (isMissingDbObject(error)) {
        return bffError("固定休曜日の保存先がまだありません。", 503);
      }
      return bffDbError(error);
    }
    await auditWrite(request, {
      feature: "schedule_month",
      action: "delete",
      targetId: body.memberId,
      targetName: body.memberId,
      after: { memberId: body.memberId, offWeekdays: [] },
      summary: "固定休曜日を解除",
    });
    return bffJson({ ok: true });
  }

  if (!isIsoDate(body.effectiveFrom)) {
    return bffError("適用開始日を指定してください。", 400);
  }
  const { error } = await supabase.from("schedule_member_fixed_offs").upsert(
    {
      member_id: body.memberId,
      off_weekdays: weekdays,
      effective_from: body.effectiveFrom,
    },
    { onConflict: "member_id" }
  );
  if (error) {
    if (isMissingDbObject(error)) {
      return bffError("固定休曜日の保存先がまだありません。", 503);
    }
    return bffDbError(error);
  }
  await auditWrite(request, {
    feature: "schedule_month",
    action: "update",
    targetId: body.memberId,
    targetName: body.memberId,
    after: { memberId: body.memberId, offWeekdays: weekdays, effectiveFrom: body.effectiveFrom },
    summary: "固定休曜日を保存",
  });
  return bffJson({ ok: true });
}

async function setFixedOffWorkday(
  request: Request,
  supabase: SupabaseClient,
  body: { memberId?: string; date?: string; working?: boolean }
) {
  if (!body.memberId || !isUuid(body.memberId) || !isIsoDate(body.date)) {
    return bffError("社員と日付を確認してください。", 400);
  }
  if (typeof body.working !== "boolean") {
    return bffError("この日の出勤・休みを確認してください。", 400);
  }
  const member = await memberExists(supabase, body.memberId);
  if (!member.ok) return bffDbError(member.error);
  if (!member.exists) return bffError("社員が見つかりません。", 404);

  if (body.working) {
    const { error } = await supabase.from("schedule_member_fixed_off_exceptions").insert({
      member_id: body.memberId,
      work_date: body.date,
    });
    if (error && error.code !== "23505") {
      if (isMissingDbObject(error)) {
        return bffError("固定休曜日の保存先がまだありません。", 503);
      }
      return bffDbError(error);
    }
    await auditWrite(request, {
      feature: "schedule_month",
      action: "update",
      targetId: body.memberId,
      targetName: `${body.memberId} ${body.date}`,
      after: { memberId: body.memberId, date: body.date, working: true },
      summary: "固定休の日出勤",
    });
    return bffJson({ ok: true });
  }

  const { error } = await supabase
    .from("schedule_member_fixed_off_exceptions")
    .delete()
    .eq("member_id", body.memberId)
    .eq("work_date", body.date);
  if (error) {
    if (isMissingDbObject(error)) {
      return bffError("固定休曜日の保存先がまだありません。", 503);
    }
    return bffDbError(error);
  }
  await auditWrite(request, {
    feature: "schedule_month",
    action: "update",
    targetId: body.memberId,
    targetName: `${body.memberId} ${body.date}`,
    after: { memberId: body.memberId, date: body.date, working: false },
    summary: "固定休の日出勤を解除",
  });
  return bffJson({ ok: true });
}
