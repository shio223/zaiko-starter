import { NextResponse } from "next/server";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
  isLegacyLoginBypassDisabled,
} from "@/lib/device-auth/config";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
import {
  deviceRequiresPasswordUnlock,
  readUnlockHeader,
  resolveDeviceFromToken,
  resolveUnlockSession,
} from "@/lib/device-auth/service";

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
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const unlock = await resolveUnlockSession(readUnlockHeader(request));
  const unlocked = Boolean(unlock && unlock.device.id === device.id);

  return NextResponse.json(
    {
      configured: true,
      registered: true,
      unlocked,
      requiresPassword: deviceRequiresPasswordUnlock(device),
      ownershipType: device.ownership_type,
      deviceType: device.device_type,
      expiresAt: device.expires_at,
      legacyBypassAllowed,
      // 外線番号は日常画面に出さない（状態APIでも返さない）
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
