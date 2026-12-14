import { NextResponse } from "next/server";
import { isUuid } from "@/lib/bff/guard";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

const SELECT =
  "id,schedule_id,customer_name,site_name,equipment_name,inspection_type,notes,returned_at,created_at,updated_at," +
  "schedule_emergency_assignments(member_id)";

function isMissing(error: { message: string; code?: string }): boolean {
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

type Row = {
  id: string;
  schedule_id: string;
  customer_name: string;
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  notes: string;
  returned_at: string | null;
  created_at: string;
  updated_at: string;
  schedule_emergency_assignments: { member_id: string }[] | null;
};

function toEmergency(row: Row) {
  const { schedule_emergency_assignments: assignments, ...rest } = row;
  return { ...rest, member_ids: (assignments ?? []).map((a) => a.member_id) };
}

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const idsParam = new URL(request.url).searchParams.get("scheduleIds")?.trim() ?? "";
  const scheduleIds = idsParam
    ? idsParam.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  if (scheduleIds.length > 2000 || !scheduleIds.every(isUuid)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }
  if (scheduleIds.length === 0) {
    return NextResponse.json(
      { emergencies: [], supported: true },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("schedule_emergencies")
    .select(SELECT)
    .in("schedule_id", scheduleIds);

  if (error) {
    if (isMissing(error)) {
      return NextResponse.json(
        { emergencies: [], supported: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    {
      emergencies: ((data ?? []) as unknown as Row[]).map(toEmergency),
      supported: true,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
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
  if (
    badId(body.scheduleId) ||
    badId(body.id) ||
    (Array.isArray(body.memberIds) && !body.memberIds.every(isUuid))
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
    return NextResponse.json({ id: data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "save") {
    if (!body.id || !body.data || !Array.isArray(body.memberIds)) {
      return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
    }
    const { error } = await supabase.rpc("save_schedule_emergency", {
      p_id: body.id,
      p_data: body.data,
      p_member_ids: body.memberIds,
    });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "returned") {
    if (!body.id || typeof body.returned !== "boolean") {
      return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
    }
    if (body.returned === true && typeof body.returnedAt === "string") {
      const { isValidReturnedAtIso } = await import("@/lib/schedule/returned-at");
      const returnedAt = body.returnedAt.trim();
      if (!isValidReturnedAtIso(returnedAt)) {
        return NextResponse.json({ error: "帰社時刻の形式が不正です。" }, { status: 400 });
      }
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
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "cancel") {
    if (!body.id) {
      return NextResponse.json({ error: "突発対応が指定されていません。" }, { status: 400 });
    }
    const { error } = await supabase.rpc("cancel_schedule_emergency", { p_id: body.id });
    if (error) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: isMissing(error) ? 503 : 400 }
      );
    }
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }

  return NextResponse.json({ error: "不明な操作です。" }, { status: 400 });
}
