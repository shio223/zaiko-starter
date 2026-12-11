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

/** 手動ロック: 解除セッションを失効（端末登録 Cookie は残す） */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  await revokeUnlockToken(readUnlockHeader(request));
  await revokeUnlockToken(readUnlockCookie(request));

  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(getUnlockCookieName(), "", getClearedUnlockCookieOptions());
  return response;
}
