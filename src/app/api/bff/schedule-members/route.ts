import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow } from "@/lib/operation-log/record";

const MEMBERS_SELECT = "id,name,display_order,is_active,created_at,updated_at";

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("schedule_members")
    .select(MEMBERS_SELECT)
    .order("display_order", { ascending: true })
    .order("name", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json(
    { data: data ?? [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: { name?: string; display_order?: number };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const name = body.name?.trim() ?? "";
  if (!name) {
    return NextResponse.json({ error: "名前が必要です。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const { data: existing, error: existingError } = await supabase
    .from("schedule_members")
    .select("id")
    .eq("name", name)
    .limit(1);
  if (existingError) {
    return NextResponse.json({ error: existingError.message }, { status: 500 });
  }
  if ((existing?.length ?? 0) > 0) {
    return NextResponse.json(
      { error: `「${name}」さんはすでに登録されています。重複登録はできません。` },
      { status: 409 }
    );
  }

  const { data, error } = await supabase
    .from("schedule_members")
    .insert({
      name,
      display_order: body.display_order ?? 0,
      is_active: true,
    })
    .select(MEMBERS_SELECT)
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const after = data?.id ? await snapshotRow(supabase, "schedule_members", String(data.id)) : null;
  await auditWrite(request, {
    feature: "schedule_month",
    action: "create",
    targetId: data?.id ? String(data.id) : null,
    targetName: name,
    before: null,
    after: after ?? data,
  });
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
