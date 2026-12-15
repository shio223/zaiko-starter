import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
  getUnlockMaxAttempts,
} from "@/lib/device-auth/config";
import { isForkliftLockEnabled } from "@/lib/device-auth/forklift-lock";
import {
  deviceRequiresPasswordUnlock,
  listRegisteredDevices,
} from "@/lib/device-auth/service";

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;

  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "認証の設定が完了していません。" }, { status: 503 });
  }

  const devices = await listRegisteredDevices();
  const active = devices.filter((d) => d.status === "active");
  const personal = active.filter((d) => d.ownership_type === "personal").length;
  const shared = active.filter((d) => d.ownership_type === "shared").length;

  return NextResponse.json(
    {
      summary: {
        activeCount: active.length,
        personalCount: personal,
        sharedCount: shared,
        unlockMaxAttempts: getUnlockMaxAttempts(),
      },
      devices: devices.map((d) => ({
        id: d.id,
        ownershipType: d.ownership_type,
        externalLineNumber: d.external_line_number,
        registeredDisplayName: d.registered_display_name ?? "",
        deviceLabel: d.device_label,
        deviceType: d.device_type,
        status: d.status,
        registeredAt: d.registered_at,
        lastUsedAt: d.last_used_at,
        expiresAt: d.expires_at,
        failedUnlockAttempts: d.failed_unlock_attempts,
        requiresPassword: deviceRequiresPasswordUnlock(d),
        revokedAt: d.revoked_at,
        revokedReason: d.revoked_reason,
        scheduleDisplay: d.access_mode === "schedule_display",
        forkliftLockEnabled: isForkliftLockEnabled(d),
      })),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
