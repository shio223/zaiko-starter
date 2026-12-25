import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isValidReturnedAtIso } from "@/lib/schedule/returned-at";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

/**
 * 帰社状態の更新。
 * - returned: true のみ → 未帰社なら NOW()（既存 RPC）
 * - returned: true + returnedAt → 指定時刻で上書き（既存カラムのみ・RPC 変更なし）
 * - returned: false → 未帰社に戻す（既存 RPC）
 * 閲覧専用端末は requireAppApiUser 側で POST 拒否。
 */
export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: { scheduleId?: string; returned?: boolean; returnedAt?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.scheduleId || typeof body.returned !== "boolean") {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, "schedules", body.scheduleId);

  if (body.returned === true && typeof body.returnedAt === "string") {
    const returnedAt = body.returnedAt.trim();
    if (!isValidReturnedAtIso(returnedAt)) {
      return NextResponse.json({ error: "帰社時刻の形式が不正です。" }, { status: 400 });
    }

    const { data: current, error: findError } = await supabase
      .from("schedules")
      .select("id, entry_type")
      .eq("id", body.scheduleId)
      .maybeSingle();
    if (findError) {
      return NextResponse.json({ error: findError.message }, { status: 400 });
    }
    if (!current) {
      return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
    }
    if (current.entry_type !== "visit") {
      return NextResponse.json(
        { error: "お客様先の予定だけ帰社時刻を設定できます。" },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from("schedules")
      .update({ returned_at: returnedAt })
      .eq("id", body.scheduleId)
      .eq("entry_type", "visit")
      .select("id, returned_at")
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (!data) {
      return NextResponse.json({ error: "帰社時刻を保存できませんでした。" }, { status: 400 });
    }
    const after = await snapshotRow(supabase, "schedules", body.scheduleId);
    await auditWrite(request, {
      feature: "schedule_today",
      action: "update",
      targetId: body.scheduleId,
      targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
      before,
      after: after ?? data,
      summary: "帰社時刻を保存",
    });
    return NextResponse.json(
      { data: { id: data.id, returned_at: data.returned_at } },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const { data, error } = await supabase.rpc("set_schedule_returned", {
    p_schedule_id: body.scheduleId,
    p_returned: body.returned,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  const payload = data as
    | { id: string; returned_at: string | null }
    | { id: string; returned_at: string | null }[]
    | null;
  const row = Array.isArray(payload) ? payload[0] : payload;
  const after = await snapshotRow(supabase, "schedules", body.scheduleId);
  await auditWrite(request, {
    feature: "schedule_today",
    action: "update",
    targetId: body.scheduleId,
    targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
    before,
    after: after ?? row,
    summary: body.returned ? "帰社" : "未帰社に戻す",
  });
  return NextResponse.json(
    { data: row },
    { headers: { "Cache-Control": "no-store" } }
  );
}
