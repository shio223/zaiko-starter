import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isUuid } from "@/lib/bff/guard";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: "予定が指定されていません。" }, { status: 400 });
  }

  let body: { schedule_changed?: boolean; schedule_changed_reason?: unknown };
  try {
    body = (await request.json()) as { schedule_changed?: boolean; schedule_changed_reason?: unknown };
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }
  if (typeof body.schedule_changed !== "boolean") {
    return NextResponse.json({ error: "予定変更の指定を確認してください。" }, { status: 400 });
  }
  const reason =
    typeof body.schedule_changed_reason === "string" ? body.schedule_changed_reason.trim() : "";

  const supabase = createSupabaseAdmin();
  const patch = {
    schedule_changed: body.schedule_changed,
    schedule_changed_reason: body.schedule_changed ? reason : "",
  };
  let updated = await supabase
    .from("schedules")
    .update(patch)
    .eq("id", id)
    .select("id,schedule_changed,schedule_changed_reason,schedule_date,inspection_type")
    .maybeSingle();
  if (updated.error && (updated.error.message ?? "").includes("schedule_changed_reason")) {
    updated = await supabase
      .from("schedules")
      .update({ schedule_changed: body.schedule_changed })
      .eq("id", id)
      .select("id,schedule_changed,schedule_date,inspection_type")
      .maybeSingle();
  }
  if (updated.error) {
    const message = updated.error.message ?? "";
    if (updated.error.code === "42703" || message.includes("schedule_changed")) {
      return NextResponse.json(
        {
          error:
            "予定変更を保存する準備がまだできていません。supabase/migrations/059_schedule_machine_number_and_changed.sql の適用が必要です。",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: message || "予定変更を保存できませんでした。" }, { status: 400 });
  }
  if (!updated.data) {
    return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
  }
  return NextResponse.json(
    {
      data: {
        ...updated.data,
        schedule_changed_reason: String(
          (updated.data as { schedule_changed_reason?: string }).schedule_changed_reason ?? ""
        ),
      },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
