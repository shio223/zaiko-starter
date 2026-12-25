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
} from "@/lib/device-auth/cookies";
import { registerDevice } from "@/lib/device-auth/service";
import type { DeviceType, OwnershipType } from "@/lib/device-auth/types";
import { auditWrite } from "@/lib/operation-log/hooks";

type Body = {
  ownershipType?: string;
  externalLineNumber?: string;
  personalDisplayName?: string;
  deviceType?: string;
  deviceLabel?: string;
  registrationCode?: string;
  idempotencyKey?: string;
};

const DEVICE_TYPES = new Set(["smartphone", "tablet", "pc", "other"]);
const OWNERSHIP = new Set(["personal", "shared"]);

function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return request.headers.get("x-real-ip") ?? "unknown";
}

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

  const ownershipType = body.ownershipType as OwnershipType;
  const deviceType = body.deviceType as DeviceType;
  if (!OWNERSHIP.has(ownershipType) || !DEVICE_TYPES.has(deviceType)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const result = await registerDevice({
    ownershipType,
    externalLineNumber: body.externalLineNumber,
    personalDisplayName: body.personalDisplayName,
    deviceType,
    deviceLabel: body.deviceLabel,
    registrationCode: body.registrationCode ?? "",
    clientIp: clientIp(request),
    existingDeviceToken: getDeviceTokenFromRequest(request),
    idempotencyKey: body.idempotencyKey,
  });

  if (!result.ok) {
    const status =
      result.code === "rate_limited" ? 429 : result.code === "conflict" ? 409 : 400;
    return NextResponse.json(
      { error: result.message, retryAfterSec: result.retryAfterSec },
      { status, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!result.reused) {
    const deviceName = (result.device.device_label || "").trim() || "（名称なし）";
    await auditWrite(request, {
      source: "device",
      actor: {
        source: "device",
        deviceId: result.device.id,
        deviceName,
        extensionNumber: (result.device.external_line_number || "").trim() || null,
        operatorName: (result.device.registered_display_name || "").trim() || null,
        operatorIdentified: Boolean((result.device.registered_display_name || "").trim()),
        ownershipType: result.device.ownership_type,
        actorUserId: null,
      },
      feature: "devices",
      action: "create",
      targetId: result.device.id,
      targetName: deviceName,
      before: null,
      after: {
        id: result.device.id,
        ownership_type: result.device.ownership_type,
        device_label: result.device.device_label,
        device_type: result.device.device_type,
        registered_display_name: result.device.registered_display_name ?? "",
        external_line_number: result.device.external_line_number,
      },
      summary: "端末を登録",
    });
  }

  const response = NextResponse.json(
    { ok: true, reused: Boolean(result.reused) },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
  // 再利用時も Cookie を延長して書き戻す（ページ更新・スリープ復帰後の維持）
  response.cookies.set(
    getDeviceCookieName(),
    result.deviceToken,
    getDeviceCookieOptions()
  );
  return response;
}
