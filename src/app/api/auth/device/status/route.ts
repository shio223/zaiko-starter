import { NextResponse } from "next/server";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
  isLegacyLoginBypassDisabled,
} from "@/lib/device-auth/config";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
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
        ownershipType: null,
        legacyBypassAllowed,
        reason: "device_unregistered",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const scheduleDisplay = isScheduleDisplayDevice(device);
  const resolved = await resolveUnlockCredential(request);
  const matched =
    resolved.inspection.ok && resolved.inspection.device.id === device.id;
  const unlocked = scheduleDisplay ? true : Boolean(matched);

  return NextResponse.json(
    {
      configured: true,
      registered: true,
      unlocked,
      requiresPassword: deviceRequiresPasswordUnlock(device),
      ownershipType: device.ownership_type,
      scheduleDisplay,
      deviceLabel: device.device_label,
      deviceType: device.device_type,
      expiresAt: device.expires_at,
      legacyBypassAllowed,
      reason: unlocked
        ? null
        : resolved.inspection.ok
          ? "device_mismatch"
          : resolved.inspection.reason,
      idleExpiresAt: unlocked && resolved.inspection.ok ? resolved.inspection.session.idle_expires_at : null,
      absoluteExpiresAt:
        unlocked && resolved.inspection.ok ? resolved.inspection.session.absolute_expires_at : null,
      unlockedOn: unlocked ? japanDateKey(new Date()) : null,
      // 外線番号は日常画面に出さない（状態APIでも返さない）
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
