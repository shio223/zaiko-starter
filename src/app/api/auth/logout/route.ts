import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import {
  getClearedUnlockCookieOptions,
  getUnlockCookieName,
} from "@/lib/device-auth/cookies";
import {
  readUnlockCookie,
  readUnlockHeader,
  revokeUnlockToken,
} from "@/lib/device-auth/service";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * サーバー側からもセッションを破棄できるようにする（主処理は画面の LogoutButton）。
 * ログイン前・未許可ユーザーでもセッション破棄できるよう is_app_user は要求しない。
 * Cookie 利用の更新系のため同一オリジンのみ受け付ける。
 * ログアウト時は端末の解除セッションも失効させる。
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  await revokeUnlockToken(readUnlockHeader(request));
  await revokeUnlockToken(readUnlockCookie(request));

  try {
    const supabase = await createServerSupabaseClient();
    // この端末のセッションのみ破棄（他端末のログインには影響させない）
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Cookie が無い場合などでも 200 でログイン画面へ誘導できるよう成功扱い
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set(getUnlockCookieName(), "", getClearedUnlockCookieOptions());
  return response;
}
