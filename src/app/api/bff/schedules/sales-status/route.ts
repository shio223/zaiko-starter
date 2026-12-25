import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isMissingSalesNoneColumn, salesStatusPatch, type SalesStatus } from "@/lib/schedule/sales-status";
import { isMissingMarkColumn } from "@/lib/supabase/schedule-series";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

const MISSING =
  "売上状態を保存する準備がまだできていません。supabase/migrations/055_held_works_sales_status.sql を適用してください。";

function isStatus(value: unknown): value is SalesStatus {
  return value === "unset" || value === "completed" || value === "none";
}

/** 連続日程は同じ工事の全日程をまとめて切り替える。売上完と売上なしは同時にしない。 */
export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: { id?: string; status?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }
  if (!body.id || !isStatus(body.status)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const current = await supabase
    .from("schedules")
    .select("id,series_id,entry_type")
    .eq("id", body.id)
    .maybeSingle();
  if (current.error) {
    if (isMissingMarkColumn(current.error) || isMissingSalesNoneColumn(current.error)) {
      return NextResponse.json({ error: MISSING }, { status: 503 });
    }
    return NextResponse.json({ error: current.error.message }, { status: 400 });
  }
  if (!current.data || current.data.entry_type !== "visit") {
    return NextResponse.json({ error: "お客様先の予定だけ売上状態を変えられます。" }, { status: 400 });
  }

  const before = await snapshotRow(supabase, "schedules", body.id);
  const patch = salesStatusPatch(body.status);
  const seriesId = typeof current.data.series_id === "string" ? current.data.series_id : "";
  let query = supabase.from("schedules").update(patch).is("deleted_at", null);
  query = seriesId ? query.eq("series_id", seriesId) : query.eq("id", body.id);
  const { error } = await query;
  if (error) {
    if (isMissingMarkColumn(error) || isMissingSalesNoneColumn(error)) {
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
    after: after ?? patch,
    summary: `売上状態: ${body.status}`,
  });
  return NextResponse.json(
    { ok: true, ...patch },
    { headers: { "Cache-Control": "no-store" } }
  );
}
