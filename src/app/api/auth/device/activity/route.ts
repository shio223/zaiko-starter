import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
import {
  resolveDeviceFromToken,
  resolveUnlockCredential,
  touchUnlockIdle,
} from "@/lib/device-auth/service";

/** 実際の操作があったときだけ無操作期限を延長する */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  const resolved = await resolveUnlockCredential(request);
  if (!resolved.inspection.ok || !resolved.token) {
    return NextResponse.json(
      {
        error: "ロック解除が必要です。",
        reason: resolved.inspection.ok ? "missing_unlock" : resolved.inspection.reason,
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const device = await resolveDeviceFromToken(getDeviceTokenFromRequest(request));
  if (!device || device.id !== resolved.inspection.device.id) {
    return NextResponse.json(
      { error: "端末の登録を確認してください。", reason: "device_mismatch" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const touched = await touchUnlockIdle(resolved.token);
  if (!touched) {
    return NextResponse.json(
      { error: "ロック解除が必要です。", reason: "invalid_unlock" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      idleExpiresAt: touched.session.idle_expires_at,
      absoluteExpiresAt: touched.session.absolute_expires_at,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
