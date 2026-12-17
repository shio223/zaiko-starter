import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
import { isDeviceAuthConfigured, isDeviceAuthDevStoreEnabled } from "@/lib/device-auth/config";
import {
  inspectDeviceToken,
  recordDeviceDiagnostic,
  type DeviceAuthDiagnosticReason,
} from "@/lib/device-auth/diagnostics";

const CLIENT_REASONS = new Set<DeviceAuthDiagnosticReason>(["network_error", "api_error"]);

/** 通信エラーと API エラーだけをクライアントから受ける。秘密情報は受け取らない。 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ ok: false }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  let reason: string | null = null;
  try {
    const body = (await request.json()) as { reason?: unknown };
    reason = typeof body.reason === "string" ? body.reason : null;
  } catch {
    reason = null;
  }
  if (!reason || !CLIENT_REASONS.has(reason as DeviceAuthDiagnosticReason)) {
    return NextResponse.json({ ok: false }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  if (isDeviceAuthConfigured() || isDeviceAuthDevStoreEnabled()) {
    const token = getDeviceTokenFromRequest(request);
    const inspected = await inspectDeviceToken(token);
    const device =
      inspected.reason === "no_cookie" || inspected.reason === "token_mismatch" ? null : inspected.device;
    await recordDeviceDiagnostic({
      request,
      reason: reason as DeviceAuthDiagnosticReason,
      device,
    });
  }

  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
