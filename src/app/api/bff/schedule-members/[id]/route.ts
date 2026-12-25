import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

type RouteContext = { params: Promise<{ id: string }> };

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
  const before = await snapshotRow(supabase, "schedule_members", id);

  if (typeof body.name === "string") {
    const name = body.name.trim();
    if (!name) {
      return NextResponse.json({ error: "名前が必要です。" }, { status: 400 });
    }
    body = { ...body, name };
    const { data: existing, error: existingError } = await supabase
      .from("schedule_members")
      .select("id")
      .eq("name", name)
      .neq("id", id)
      .limit(1);
    if (existingError) {
      return NextResponse.json({ error: existingError.message }, { status: 500 });
    }
    if ((existing?.length ?? 0) > 0) {
      return NextResponse.json(
        { error: `「${name}」さんはすでに登録されています。別の名前にしてください。` },
        { status: 409 }
      );
    }
  }

  const { error } = await supabase.from("schedule_members").update(body).eq("id", id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const after = await snapshotRow(supabase, "schedule_members", id);
  await auditWrite(request, {
    feature: "schedule_month",
    action: "update",
    targetId: id,
    targetName: targetNameFrom(after ?? before, ["name"]),
    before,
    after,
  });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
