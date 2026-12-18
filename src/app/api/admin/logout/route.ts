import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import { ADMIN_DEV_COOKIE } from "@/lib/device-auth/admin-session";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  if (isSupabaseConfigured()) {
    try {
      const supabase = await createServerSupabaseClient();
      // このブラウザの管理者セッションだけを捨てる。期限切れを延命しない。
      // 端末登録 Cookie と業務用の解除 Cookie はここでは消さない。
      await supabase.auth.signOut({ scope: "local" });
    } catch {
      // 続行して Cookie 削除
    }
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(ADMIN_DEV_COOKIE, "", {
    httpOnly: true,
    path: "/",
    maxAge: 0,
  });
  return response;
}
