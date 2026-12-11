import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
import {
  getDeviceCookieName,
  getDeviceCookieOptions,
  getUnlockCookieName,
  getUnlockCookieOptions,
} from "@/lib/device-auth/cookies";
import { attemptPasswordUnlock, unlockCookieMaxAgeSec } from "@/lib/device-auth/service";

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip") ?? "unknown";
}

type Body = {
  email?: unknown;
  password?: unknown;
};

/**
 * 5回不正解後の ID・パスワード解除。
 * Auth Cookie はレスポンスに載せない（一般端末に管理者セッションを残さない）。
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json(
      { error: "認証の設定が完了していません。" },
      { status: 503 }
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email : "";
  const password = typeof body.password === "string" ? body.password : "";

  const result = await attemptPasswordUnlock({
    deviceToken: getDeviceTokenFromRequest(request),
    email,
    password,
    clientIp: clientIp(request),
  });

  if (!result.ok) {
    const status =
      result.code === "unauthorized"
        ? 401
        : result.code === "rate_limited"
          ? 429
          : result.code === "forbidden"
            ? 403
            : result.code === "config"
              ? 503
              : result.code === "not_required"
                ? 409
                : 401;
    return NextResponse.json(
      {
        error: result.message,
        retryAfterSec: result.retryAfterSec,
      },
      { status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const response = NextResponse.json(
    { ok: true, unlockToken: result.unlockToken },
    { headers: { "Cache-Control": "no-store" } }
  );

  if (result.rotatedDeviceToken) {
    response.cookies.set(
      getDeviceCookieName(),
      result.rotatedDeviceToken,
      getDeviceCookieOptions()
    );
  }

  response.cookies.set(
    getUnlockCookieName(),
    result.unlockToken,
    getUnlockCookieOptions(unlockCookieMaxAgeSec())
  );

  // Supabase Auth Cookie は一切付与しない
  return response;
}
