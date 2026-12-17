import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** 管理者だけが端末IDでSE権限を付け外しする。氏名や端末名では判定しない。 */
export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase.from("support_chat_operators").select("device_id");
  if (error) return json(503, { error: "SE権限の一覧を取得できません。043の適用後に使えます。", deviceIds: [] });
  return json(200, { deviceIds: (data ?? []).map((row) => String(row.device_id)) });
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  let body: { deviceId?: string; enabled?: boolean };
  try {
    body = (await request.json()) as { deviceId?: string; enabled?: boolean };
  } catch {
    return json(400, { error: "リクエスト形式が不正です。" });
  }
  const deviceId = String(body.deviceId ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return json(400, { error: "端末を確認してください。" });
  const supabase = createSupabaseAdmin();
  if (body.enabled) {
    const { data: device, error: deviceError } = await supabase
      .from("registered_devices")
      .select("id,status")
      .eq("id", deviceId)
      .maybeSingle();
    if (deviceError || !device || device.status !== "active") {
      return json(400, { error: "有効な端末だけにSE権限を付けられます。" });
    }
    const { error } = await supabase.from("support_chat_operators").upsert({ device_id: deviceId });
    if (error) return json(503, { error: "SE権限を保存できません。043の適用後に使えます。" });
  } else {
    const { error } = await supabase.from("support_chat_operators").delete().eq("device_id", deviceId);
    if (error) return json(503, { error: "SE権限を保存できません。043の適用後に使えます。" });
  }
  return json(200, { ok: true });
}
