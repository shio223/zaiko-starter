import { NextResponse } from "next/server";
import { isMissingFactoryWorkColumn } from "@/lib/schedule/factory-work";
import { isUuid } from "@/lib/bff/guard";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import {
  syncServiceRecordsAfterEmergencyChange,
  syncServiceRecordsAfterScheduleChange,
} from "@/lib/service-records/sync";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { calendarActorStamp, recordCalendarDeletion } from "@/lib/schedule/logical-delete";

const SELECT_036 =
  "id,schedule_id,customer_name,site_name,equipment_name,inspection_type,notes,returned_at,origin,started_at,received_at,status,created_at,updated_at," +
  "schedule_emergency_assignments(member_id)";

const SELECT_023 =
  "id,schedule_id,customer_name,site_name,equipment_name,inspection_type,notes,returned_at,created_at,updated_at," +
  "schedule_emergency_assignments(member_id)";

function isMissing(error: { message: string; code?: string }): boolean {
  return (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "42703" ||
    error.code === "PGRST202" ||
    error.code === "PGRST204" ||
    error.code === "PGRST205" ||
    error.code === "PGRST200" ||
    error.message.includes("Could not find") ||
    error.message.includes("does not exist")
  );
}

type Row = {
  id: string;
  schedule_id: string;
  customer_name: string;
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  notes: string;
  returned_at: string | null;
  origin?: string | null;
  started_at?: string | null;
  received_at?: string | null;
  status?: string | null;
  created_at: string;
  updated_at: string;
  schedule_emergency_assignments: { member_id: string }[] | null;
};

function toEmergency(row: Row) {
  const { schedule_emergency_assignments: assignments, ...rest } = row;
  return { ...rest, member_ids: (assignments ?? []).map((a) => a.member_id) };
}

function normalizeMemberIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  if (!raw.every((id) => typeof id === "string" && isUuid(id))) return null;
  return [...new Set(raw)];
}

function jstDateKey(iso: string): string | null {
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
}

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const url = new URL(request.url);
  const idsParam = url.searchParams.get("scheduleIds")?.trim() ?? "";
  const carryOverBefore = url.searchParams.get("carryOverBefore")?.trim() ?? "";
  const scheduleIds = idsParam
    ? idsParam.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  if (scheduleIds.length > 2000 || !scheduleIds.every(isUuid)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }
  if (carryOverBefore && !/^\d{4}-\d{2}-\d{2}$/.test(carryOverBefore)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }
  if (scheduleIds.length === 0 && !carryOverBefore) {
    return NextResponse.json(
      { emergencies: [], supported: true },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const supabase = createSupabaseAdmin();
  const byId = new Map<string, ReturnType<typeof toEmergency>>();

  const mergeRows = (rows: Row[]) => {
    for (const row of rows) {
      const emergency = toEmergency(row);
      byId.set(emergency.id, emergency);
    }
  };

  if (scheduleIds.length > 0) {
    let { data, error } = await supabase
      .from("schedule_emergencies")
      .select(SELECT_036)
      .in("schedule_id", scheduleIds)
      .is("deleted_at", null);

    if (error && (isMissing(error) || /deleted_at/.test(error.message ?? ""))) {
      const fallback = await supabase
        .from("schedule_emergencies")
        .select(error && /deleted_at/.test(error.message ?? "") ? SELECT_036 : SELECT_023)
        .in("schedule_id", scheduleIds);
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      if (isMissing(error)) {
        return NextResponse.json(
          { emergencies: [], supported: false },
          { headers: { "Cache-Control": "no-store" } }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    mergeRows((data ?? []) as unknown as Row[]);
  }

  // 当日予定外の突発:
  //  - 未対応かつ受付日(JST) < 表示日（繰り越し）
  //  - 表示日に対応開始／帰社した（翌日対応の記録を残す）
  // 毎日新規レコードは作らない
  const extraScheduleIds: string[] = [];
  const rememberExtra = (row: Row) => {
    if (scheduleIds.includes(row.schedule_id)) return;
    if (!byId.has(row.id)) {
      extraScheduleIds.push(row.schedule_id);
    }
    mergeRows([row]);
  };

  if (carryOverBefore) {
    let { data, error } = await supabase
      .from("schedule_emergencies")
      .select(SELECT_036)
      .is("deleted_at", null)
      .limit(800);

    if (error && isMissing(error)) {
      // 036 未適用時は繰り越しなし（status / received_at 列無し）
      data = [];
      error = null;
    }

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    for (const row of (data ?? []) as unknown as Row[]) {
      if (scheduleIds.includes(row.schedule_id) && byId.has(row.id)) continue;

      const receivedKey = jstDateKey(row.received_at || row.created_at);
      const startedKey = row.started_at ? jstDateKey(row.started_at) : null;
      const returnedKey = row.returned_at ? jstDateKey(row.returned_at) : null;
      const isPendingCarry =
        row.status === "not_started" &&
        !row.returned_at &&
        Boolean(receivedKey && receivedKey < carryOverBefore);
      const isActiveOnBoard =
        startedKey === carryOverBefore || returnedKey === carryOverBefore;

      if (!isPendingCarry && !isActiveOnBoard) continue;
      rememberExtra(row);
    }
  }

  // 繰り越し／当日活動の土台（表示のみ。新規予定は作らない）
  let linkedSchedules: Record<string, unknown>[] = [];
  if (extraScheduleIds.length > 0) {
    const uniqueIds = [...new Set(extraScheduleIds)];
    const linkedSelect =
      "id,schedule_date,entry_type,customer_name,site_name,equipment_name,inspection_type," +
      "start_time,end_time,notes,red_note,source_type,source_id,returned_at,created_at,updated_at," +
      "is_tentative,series_id,series_start,series_end,series_index,series_length,case_owner," +
      "equipment_name_2,inspection_type_2,equipment2_member_ids," +
      "schedule_assignments(member_id)";
    let linkedQuery = await supabase
      .from("schedules")
      .select(linkedSelect + ",is_factory_work")
      .in("id", uniqueIds);
    if (linkedQuery.error && isMissingFactoryWorkColumn(linkedQuery.error)) {
      linkedQuery = await supabase.from("schedules").select(linkedSelect).in("id", uniqueIds);
    }
    const { data: linked, error: linkedError } = linkedQuery;

    if (!linkedError && linked) {
      linkedSchedules = linked as unknown as Record<string, unknown>[];
    } else if (linkedError) {
      // 列不足時は最低限 id + case_owner（繰り越し表示は続行）
      const fallback = await supabase
        .from("schedules")
        .select("id,schedule_date,case_owner,created_at,updated_at,schedule_assignments(member_id)")
        .in("id", uniqueIds);
      if (!fallback.error && fallback.data) {
        linkedSchedules = fallback.data as unknown as Record<string, unknown>[];
      }
    }
  }

  return NextResponse.json(
    {
      emergencies: [...byId.values()],
      linkedSchedules,
      supported: true,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  return withBusinessIdempotency(request, "schedule-emergencies", () => postEmergency(request));
}

async function postEmergency(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: {
    action?: string;
    scheduleId?: string;
    id?: string;
    data?: Record<string, unknown>;
    memberIds?: string[];
    returned?: boolean;
    returnedAt?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const action = body.action;
  const badId = (v: unknown) => v !== undefined && !isUuid(v);
  const memberIds = body.memberIds === undefined ? undefined : normalizeMemberIds(body.memberIds);
  if (
    badId(body.scheduleId) ||
    badId(body.id) ||
    (body.memberIds !== undefined && memberIds === null)
  ) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  if (action === "start") {
    if (!body.scheduleId) {
      return NextResponse.json({ error: "予定が指定されていません。" }, { status: 400 });
    }
    const { data, error } = await supabase.rpc("start_schedule_emergency", {
      p_schedule_id: body.scheduleId,
    });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    await syncServiceRecordsAfterEmergencyChange(supabase, { savedIds: [String(data)], request });
    const after = await snapshotRow(supabase, "schedule_emergencies", String(data));
    await auditWrite(request, {
      feature: "schedule_today",
      action: "create",
      targetId: String(data),
      targetName: targetNameFrom(after, ["customer_name", "site_name"]),
      before: null,
      after,
      summary: "突発対応を開始",
    });
    return NextResponse.json({ id: data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "create_standalone") {
    if (!body.data || memberIds === null || memberIds === undefined) {
      return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
    }
    const payload = { ...body.data };
    if ("case_owner" in payload) {
      payload.case_owner = normalizeCaseOwner(payload.case_owner);
    }
    const { data, error } = await supabase.rpc("create_standalone_emergency", {
      p_data: payload,
      p_member_ids: memberIds,
    });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    await syncServiceRecordsAfterEmergencyChange(supabase, { savedIds: [String(data)], request });
    const after = await snapshotRow(supabase, "schedule_emergencies", String(data));
    await auditWrite(request, {
      feature: "schedule_today",
      action: "create",
      targetId: String(data),
      targetName: targetNameFrom(after, ["customer_name", "site_name"]),
      before: null,
      after,
      summary: "単独の突発対応を登録",
    });
    return NextResponse.json({ id: data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "begin") {
    if (!body.id || memberIds === null || memberIds === undefined) {
      return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
    }
    if (memberIds.length < 1) {
      return NextResponse.json(
        { error: "対応開始には担当者を1人以上選んでください。" },
        { status: 400 }
      );
    }
    const before = await snapshotRow(supabase, "schedule_emergencies", body.id);
    const { data, error } = await supabase.rpc("begin_schedule_emergency", {
      p_id: body.id,
      p_member_ids: memberIds,
    });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    await syncServiceRecordsAfterEmergencyChange(supabase, { savedIds: [String(data)], request });
    const after = await snapshotRow(supabase, "schedule_emergencies", String(data));
    await auditWrite(request, {
      feature: "schedule_today",
      action: "update",
      targetId: String(data),
      targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
      before,
      after,
      summary: "突発対応を開始",
    });
    return NextResponse.json({ id: data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "unbegin") {
    if (!body.id) {
      return NextResponse.json({ error: "突発対応が指定されていません。" }, { status: 400 });
    }
    const before = await snapshotRow(supabase, "schedule_emergencies", body.id);
    const { data, error } = await supabase.rpc("unbegin_schedule_emergency", {
      p_id: body.id,
    });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    await syncServiceRecordsAfterEmergencyChange(supabase, { savedIds: [String(data)], request });
    const after = await snapshotRow(supabase, "schedule_emergencies", String(data));
    await auditWrite(request, {
      feature: "schedule_today",
      action: "update",
      targetId: String(data),
      targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
      before,
      after,
      summary: "突発対応の開始を取り消し",
    });
    return NextResponse.json({ id: data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "save") {
    if (!body.id || !body.data || memberIds === null || memberIds === undefined) {
      return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
    }
    const payload = { ...body.data };
    if ("case_owner" in payload) {
      payload.case_owner = normalizeCaseOwner(payload.case_owner);
    }
    const before = await snapshotRow(supabase, "schedule_emergencies", body.id);
    const { error } = await supabase.rpc("save_schedule_emergency", {
      p_id: body.id,
      p_data: payload,
      p_member_ids: memberIds,
    });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    await syncServiceRecordsAfterEmergencyChange(supabase, { savedIds: [body.id], request });
    const after = await snapshotRow(supabase, "schedule_emergencies", body.id);
    await auditWrite(request, {
      feature: "schedule_today",
      action: "update",
      targetId: body.id,
      targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
      before,
      after,
      summary: "突発対応を保存",
    });
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "returned") {
    if (!body.id || typeof body.returned !== "boolean") {
      return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
    }
    const before = await snapshotRow(supabase, "schedule_emergencies", body.id);
    if (body.returned === true && typeof body.returnedAt === "string") {
      const { isValidReturnedAtIso } = await import("@/lib/schedule/returned-at");
      const returnedAt = body.returnedAt.trim();
      if (!isValidReturnedAtIso(returnedAt)) {
        return NextResponse.json({ error: "帰社時刻の形式が不正です。" }, { status: 400 });
      }
      // 036 適用後は trigger が status を returned に合わせる
      const { error } = await supabase
        .from("schedule_emergencies")
        .update({ returned_at: returnedAt })
        .eq("id", body.id);
      if (error) {
        return NextResponse.json(
          { error: error.message, code: error.code },
          { status: isMissing(error) ? 503 : 400 }
        );
      }
      const after = await snapshotRow(supabase, "schedule_emergencies", body.id);
      await auditWrite(request, {
        feature: "schedule_today",
        action: "update",
        targetId: body.id,
        targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
        before,
        after,
        summary: "突発対応の帰社時刻を保存",
      });
      return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    const { error } = await supabase.rpc("set_schedule_emergency_returned", {
      p_id: body.id,
      p_returned: body.returned,
    });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    const after = await snapshotRow(supabase, "schedule_emergencies", body.id);
    await auditWrite(request, {
      feature: "schedule_today",
      action: "update",
      targetId: body.id,
      targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
      before,
      after,
      summary: body.returned ? "突発対応を帰社" : "突発対応を未帰社に戻す",
    });
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "cancel") {
    if (!body.id) {
      return NextResponse.json({ error: "突発対応が指定されていません。" }, { status: 400 });
    }
    const emergency = await supabase
      .from("schedule_emergencies")
      .select("id,schedule_id,origin")
      .eq("id", body.id)
      .maybeSingle();
    if (emergency.error) {
      return NextResponse.json({ error: emergency.error.message }, { status: 400 });
    }
    if ((emergency.data as { origin?: string } | null)?.origin === "standalone") {
      const scheduleId = (emergency.data as { schedule_id?: string }).schedule_id;
      if (scheduleId) {
        const base = await supabase
          .from("schedules")
          .select("schedule_date")
          .eq("id", scheduleId)
          .maybeSingle();
        const date = (base.data as { schedule_date?: string } | null)?.schedule_date ?? "";
        const { isPastScheduleDate, PAST_SCHEDULE_DELETE_MESSAGE } = await import(
          "@/lib/schedule/past-delete"
        );
        if (isPastScheduleDate(date)) {
          return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
        }
      }
    }
    const before = await snapshotRow(supabase, "schedule_emergencies", body.id);
    if (!before || before.deleted_at) {
      return NextResponse.json({ error: "突発対応が見つかりません。" }, { status: 404 });
    }
    const { error } = await supabase.rpc("cancel_schedule_emergency", { p_id: body.id });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    const actor = await calendarActorStamp(request);
    const scheduleId = String(before.schedule_id ?? "");
    await recordCalendarDeletion(supabase, {
      kind: "emergency",
      targetId: body.id,
      relatedIds: {
        schedule_id: before.origin === "standalone" ? scheduleId : null,
        emergency_id: body.id,
      },
      customerName: String(before.customer_name ?? ""),
      workDate: null,
      equipment: [
        {
          equipment_name: String(before.equipment_name ?? ""),
          machine_number: "",
          facility_name: "",
        },
      ],
      snapshot: before,
      actor,
    });
    if (before.origin === "standalone" && scheduleId) {
      await supabase
        .from("schedules")
        .update({ deleted_by: actor.deletedBy })
        .eq("id", scheduleId);
      await syncServiceRecordsAfterScheduleChange(
        supabase,
        { savedIds: [scheduleId], request }
      ).catch(() => undefined);
    }
    await syncServiceRecordsAfterEmergencyChange(supabase, { removedIds: [body.id], request });
    const after = await snapshotRow(supabase, "schedule_emergencies", body.id);
    await auditWrite(request, {
      feature: "schedule_today",
      action: "delete",
      targetId: body.id,
      targetName: targetNameFrom(before, ["customer_name", "site_name"]),
      before,
      after,
      summary: "突発対応を取消",
    });
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }

  return NextResponse.json({ error: "不明な操作です。" }, { status: 400 });
}
