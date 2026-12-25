import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { SHELVES_SELECT, SHELVES_TABLE } from "@/lib/supabase/shelves-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const { id } = await context.params;
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from(SHELVES_TABLE)
    .select(SHELVES_SELECT)
    .eq("id", id)
    .single();

  if (error) {
    if (error.code === "PGRST116") {
      return NextResponse.json({ data: null }, { status: 404 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const { id } = await context.params;
  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, SHELVES_TABLE, id);
  const { data, error } = await supabase
    .from(SHELVES_TABLE)
    .update(body)
    .eq("id", id)
    .select()
    .single();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  await auditWrite(request, {
    feature: "masters",
    action: "update",
    targetId: id,
    targetName: targetNameFrom(data as Record<string, unknown>, ["shelf_name", "shelf_number", "name"]),
    before,
    after: data,
  });
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const { id } = await context.params;
  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, SHELVES_TABLE, id);
  const { error } = await supabase.from(SHELVES_TABLE).delete().eq("id", id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  await auditWrite(request, {
    feature: "masters",
    action: "delete",
    targetId: id,
    targetName: targetNameFrom(before, ["shelf_name", "shelf_number", "name"]),
    before,
    after: null,
  });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
