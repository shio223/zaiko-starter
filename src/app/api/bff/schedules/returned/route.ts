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

  let body: { scheduleId?: string; returned?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.scheduleId || typeof body.returned !== "boolean") {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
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
  return NextResponse.json(
    { data: row },
    { headers: { "Cache-Control": "no-store" } }
  );
}
