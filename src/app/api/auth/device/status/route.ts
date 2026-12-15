import { NextResponse } from "next/server";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
  isLegacyLoginBypassDisabled,
} from "@/lib/device-auth/config";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
import { isForkliftLockEnabled } from "@/lib/device-auth/forklift-lock";
import {
  deviceRequiresPasswordUnlock,
  japanDateKey,
  resolveDeviceFromToken,
  resolveUnlockCredential,
} from "@/lib/device-auth/service";
import { isScheduleDisplayDevice } from "@/lib/device-auth/schedule-display";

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
  const device = await resolveDeviceFromToken(deviceToken);
  if (!device) {
    return NextResponse.json(
      {
        configured: true,
        registered: false,
        unlocked: false,
        requiresPassword: false,
        forkliftLockEnabled: true,
        ownershipType: null,
        legacyBypassAllowed,
        reason: "device_unregistered",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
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

  return NextResponse.json(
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
}
