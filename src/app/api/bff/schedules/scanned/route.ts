import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: {
    scanKey?: string;
    schedule?: Record<string, unknown>;
    memberIds?: string[];
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.scanKey || !body.schedule || !Array.isArray(body.memberIds)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase.rpc("save_scanned_schedule", {
    p_scan_key: body.scanKey,
    p_schedule: body.schedule,
    p_member_ids: body.memberIds,
  });

  if (error) {
    const missing =
      error.code === "PGRST202" ||
      error.code === "42883" ||
      error.message.includes("Could not find the function");
    return NextResponse.json(
      { error: error.message, code: error.code, missingFunction: missing },
      { status: missing ? 503 : 400 }
    );
  }

  const rows = (Array.isArray(data) ? data : [data]) as {
    saved_id: string;
    was_created: boolean;
  }[];
  const row = rows[0];
  if (!row?.saved_id) {
    return NextResponse.json(
      { error: "予定の登録結果を確認できませんでした。" },
      { status: 500 }
    );
  }

  return NextResponse.json(
    { id: row.saved_id, created: Boolean(row.was_created), serverGuarded: true },
    { headers: { "Cache-Control": "no-store" } }
  );
}
