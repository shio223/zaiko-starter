import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isMissingMarkColumn } from "@/lib/supabase/schedule-series";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

const MISSING =
  "売上完を保存する準備がまだできていません。supabase/migrations/044_held_works_sales_complete_remaining.sql を適用してください。";

/** 連続日程は同じ工事の全日程をまとめて切り替える。 */
export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: { id?: string; completed?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }
  if (!body.id || typeof body.completed !== "boolean") {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const current = await supabase
    .from("schedules")
    .select("id,series_id,entry_type")
    .eq("id", body.id)
    .maybeSingle();
  if (current.error) {
    if (isMissingMarkColumn(current.error)) {
      return NextResponse.json({ error: MISSING }, { status: 503 });
    }
    return NextResponse.json({ error: current.error.message }, { status: 400 });
  }
  if (!current.data || current.data.entry_type !== "visit") {
    return NextResponse.json({ error: "お客様先の予定だけ売上完にできます。" }, { status: 400 });
  }

  const before = await snapshotRow(supabase, "schedules", body.id);
  const seriesId = typeof current.data.series_id === "string" ? current.data.series_id : "";
  const patch = body.completed
    ? { sales_completed: true, sales_none: false }
    : { sales_completed: false };
  let query = supabase.from("schedules").update(patch);
  query = seriesId ? query.eq("series_id", seriesId) : query.eq("id", body.id);
  let { error } = await query;
  if (error && (error.message ?? "").includes("sales_none")) {
    let fallback = supabase.from("schedules").update({ sales_completed: body.completed });
    fallback = seriesId ? fallback.eq("series_id", seriesId) : fallback.eq("id", body.id);
    const retried = await fallback;
    error = retried.error;
  }
  if (error) {
    if (isMissingMarkColumn(error)) {
      return NextResponse.json({ error: MISSING }, { status: 503 });
    }
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const after = await snapshotRow(supabase, "schedules", body.id);
  await auditWrite(request, {
    feature: "schedule_today",
    action: "update",
    targetId: body.id,
    targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
    before,
    after: after ?? { sales_completed: body.completed },
    summary: body.completed ? "売上完" : "売上完を解除",
  });
  return NextResponse.json(
    { ok: true, sales_completed: body.completed },
    { headers: { "Cache-Control": "no-store" } }
  );
}
