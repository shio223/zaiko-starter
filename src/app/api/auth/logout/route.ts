import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * サーバー側からもセッションを破棄できるようにする（主処理は画面の LogoutButton）。
 * ログイン前・未許可ユーザーでもセッション破棄できるよう is_app_user は要求しない。
 * Cookie 利用の更新系のため同一オリジンのみ受け付ける。
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  try {
    const supabase = await createServerSupabaseClient();
    // この端末のセッションのみ破棄（他端末のログインには影響させない）
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Cookie が無い場合などでも 200 でログイン画面へ誘導できるよう成功扱い
  }
  return NextResponse.json({ ok: true });
}
