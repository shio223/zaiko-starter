import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const shelfNumber = (new URL(request.url).searchParams.get("shelfNumber") ?? "").trim();
  if (!shelfNumber) {
    return NextResponse.json({ count: 0 }, { headers: { "Cache-Control": "no-store" } });
  }

  const supabase = createSupabaseAdmin();
  // 既存クライアント互換: shelf_number 列が無い環境では shelf_code を見る
  let count = 0;
  const byCode = await supabase
    .from("products")
    .select("id", { count: "exact", head: true })
    .eq("shelf_code", shelfNumber);
  if (!byCode.error) {
    count = byCode.count ?? 0;
  } else {
    const byNumber = await supabase
      .from("products")
      .select("id", { count: "exact", head: true })
      .eq("shelf_number", shelfNumber);
    if (byNumber.error) {
      return NextResponse.json({ error: byNumber.error.message }, { status: 500 });
    }
    count = byNumber.count ?? 0;
  }

  return NextResponse.json({ count }, { headers: { "Cache-Control": "no-store" } });
}
