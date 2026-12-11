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
import { attemptUnlock, unlockCookieMaxAgeSec } from "@/lib/device-auth/service";

type Body = {
  vehicle?: unknown;
  x?: unknown;
  y?: unknown;
};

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

  const vehicle = typeof body.vehicle === "string" ? body.vehicle : "";
  const x = typeof body.x === "number" ? body.x : NaN;
  const y = typeof body.y === "number" ? body.y : NaN;

  if (!vehicle || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    return NextResponse.json({ error: "リクエストが不正です。" }, { status: 400 });
  }

  const result = await attemptUnlock({
    deviceToken: getDeviceTokenFromRequest(request),
    vehicle,
    x,
    y,
  });

  if (!result.ok) {
    if (result.code === "invalid") {
      return NextResponse.json(
        { matched: false, message: result.message },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    if (result.code === "requires_password") {
      return NextResponse.json(
        {
          matched: false,
          requiresPassword: true,
          message: result.message,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    const status =
      result.code === "unauthorized" ? 401 : result.code === "config" ? 503 : 400;
    return NextResponse.json(
      { matched: false, error: result.message },
      { status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const response = NextResponse.json(
    { matched: true, unlockToken: result.unlockToken },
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

  return response;
}
