import { NextResponse } from "next/server";
import {
  getDeviceRegistrationDays,
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
  isLegacyLoginBypassDisabled,
} from "@/lib/device-auth/config";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
import {
  getDeviceCookieName,
  getDeviceCookieOptions,
} from "@/lib/device-auth/cookies";
import { isForkliftLockEnabled } from "@/lib/device-auth/forklift-lock";
import { inspectDeviceToken, recordDeviceDiagnostic } from "@/lib/device-auth/diagnostics";
import {
  deviceRequiresPasswordUnlock,
  japanDateKey,
  resolveUnlockCredential,
} from "@/lib/device-auth/service";
import { isScheduleDisplayDevice } from "@/lib/device-auth/schedule-display";
import { getDeviceStore } from "@/lib/device-auth/store";

export async function GET(request: Request) {
  const legacyBypassAllowed = !isLegacyLoginBypassDisabled();

  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json(
      {
        configured: false,
        registered: false,
        unlocked: false,
        requiresPassword: false,
        forkliftLockEnabled: true,
        legacyBypassAllowed,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const deviceToken = getDeviceTokenFromRequest(request);
  const inspected = await inspectDeviceToken(deviceToken);
  if (inspected.reason !== "active" || !inspected.device || !deviceToken) {
    const reason = inspected.reason === "active" ? "no_cookie" : inspected.reason;
    await recordDeviceDiagnostic({
      request,
      reason,
      device: inspected.device,
    });
    return NextResponse.json(
      {
        configured: true,
        registered: false,
        unlocked: false,
        requiresPassword: false,
        forkliftLockEnabled: true,
        ownershipType: null,
        legacyBypassAllowed,
        reason,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  let device = inspected.device;

  // 閲覧専用・ロックOFFでも Cookie / 登録期限が切れないよう、残日数が半分未満なら延長
  const remainingMs = new Date(device.expires_at).getTime() - Date.now();
  const halfMs = (getDeviceRegistrationDays() / 2) * 86_400_000;
  if (remainingMs < halfMs) {
    const nextExpiry = new Date(
      Date.now() + getDeviceRegistrationDays() * 86_400_000
    ).toISOString();
    const updated = await getDeviceStore().updateDevice(device.id, {
      expires_at: nextExpiry,
      last_used_at: new Date().toISOString(),
    });
    if (updated) device = updated;
  }

  const scheduleDisplay = isScheduleDisplayDevice(device);
  // 未設定・不明は true（ロックあり）へ倒す
  const forkliftLockEnabled = isForkliftLockEnabled(device);
  const resolved = await resolveUnlockCredential(request);
  const matched =
    resolved.inspection.ok && resolved.inspection.device.id === device.id;
  // 閲覧専用、またはロックOFFの通常端末は解除セッションなしで unlocked
  const unlocked = scheduleDisplay
    ? true
    : !forkliftLockEnabled
      ? true
      : Boolean(matched);

  const response = NextResponse.json(
    {
      configured: true,
      registered: true,
      unlocked,
      requiresPassword: deviceRequiresPasswordUnlock(device),
      ownershipType: device.ownership_type,
      scheduleDisplay,
      forkliftLockEnabled,
      deviceLabel: device.device_label,
      deviceType: device.device_type,
      expiresAt: device.expires_at,
      legacyBypassAllowed,
      reason: unlocked
        ? null
        : resolved.inspection.ok
          ? "device_mismatch"
          : resolved.inspection.reason,
      idleExpiresAt:
        unlocked && forkliftLockEnabled && resolved.inspection.ok
          ? resolved.inspection.session.idle_expires_at
          : null,
      absoluteExpiresAt:
        unlocked && forkliftLockEnabled && resolved.inspection.ok
          ? resolved.inspection.session.absolute_expires_at
          : null,
      unlockedOn:
        unlocked && forkliftLockEnabled ? japanDateKey(new Date()) : null,
    },
    { headers: { "Cache-Control": "no-store" } }
  );

  // ページ更新・スリープ復帰時の status 成功で Cookie 有効期限を延長（再登録防止）
  response.cookies.set(
    getDeviceCookieName(),
    deviceToken,
    getDeviceCookieOptions()
  );
  return response;
}
