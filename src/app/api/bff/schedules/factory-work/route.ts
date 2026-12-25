import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isMissingFactoryWorkColumn } from "@/lib/schedule/factory-work";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

/**
 * その日の訪問予定を工場作業にする / 外す。
 * 工場作業にすると帰社は外れる。帰社済みへの変更は帰社 API 側で工場作業を外す。
 * 閲覧専用端末は requireAppApiUser 側で POST 拒否。
 */
export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: { scheduleId?: string; factoryWork?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.scheduleId || typeof body.factoryWork !== "boolean") {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  let current = await supabase
    .from("schedules")
    .select("id, entry_type, deleted_at")
    .eq("id", body.scheduleId)
    .maybeSingle();
  if (current.error && /deleted_at/.test(current.error.message ?? "")) {
    const fallback = await supabase
      .from("schedules")
      .select("id, entry_type")
      .eq("id", body.scheduleId)
      .maybeSingle();
    current = fallback as typeof current;
  }
  if (current.error) {
    if (isMissingFactoryWorkColumn(current.error)) {
      return NextResponse.json(
        {
          error:
            "工場作業を保存する準備がまだできていません。supabase/migrations/041_schedule_factory_work.sql を適用してください。",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: current.error.message }, { status: 400 });
  }
  if (!current.data || (current.data as { deleted_at?: string | null }).deleted_at) {
    return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
  }
  if (current.data.entry_type !== "visit") {
    return NextResponse.json(
      { error: "お客様先の予定だけ工場作業にできます。" },
      { status: 400 }
    );
  }

  const before = await snapshotRow(supabase, "schedules", body.scheduleId);
  const patch = body.factoryWork
    ? { is_factory_work: true, returned_at: null }
    : { is_factory_work: false };

  const { data, error } = await supabase
    .from("schedules")
    .update(patch)
    .eq("id", body.scheduleId)
    .eq("entry_type", "visit")
    .select("id, returned_at, is_factory_work")
    .maybeSingle();

  if (error) {
    if (isMissingFactoryWorkColumn(error)) {
      return NextResponse.json(
        {
          error:
            "工場作業を保存する準備がまだできていません。supabase/migrations/041_schedule_factory_work.sql を適用してください。",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (!data) {
    return NextResponse.json({ error: "工場作業を保存できませんでした。" }, { status: 400 });
  }

  const after = await snapshotRow(supabase, "schedules", body.scheduleId);
  await auditWrite(request, {
    feature: "schedule_today",
    action: "update",
    targetId: body.scheduleId,
    targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
    before,
    after: after ?? data,
    summary: body.factoryWork ? "工場作業にする" : "工場作業を外す",
  });
  return NextResponse.json(
    {
      data: {
        id: data.id,
        returned_at: data.returned_at,
        is_factory_work: Boolean(data.is_factory_work),
      },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
