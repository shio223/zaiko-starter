/**
 * お知らせ API 用: ロック解除済み／閲覧専用／ロックOFF の登録端末を解決する。
 * 未認証には端末・社員情報を返さない（呼び出し側で空応答）。
 */
import {
  getDeviceTokenFromRequest,
  resolveScheduleDisplayDevice,
  requireUnlockedDevice,
} from "@/lib/device-auth/api-guard";
import { isForkliftLockEnabled } from "@/lib/device-auth/forklift-lock";
import { isScheduleDisplayDevice } from "@/lib/device-auth/schedule-display";
import { resolveDeviceFromToken } from "@/lib/device-auth/service";
import type { RegisteredDevice } from "@/lib/device-auth/types";

export async function resolveAnnouncementDevice(
  request: Request
): Promise<RegisteredDevice | null> {
  const display = await resolveScheduleDisplayDevice(request);
  if (display) return display;

  const token = getDeviceTokenFromRequest(request);
  const cookieDevice = await resolveDeviceFromToken(token);
  if (
    cookieDevice &&
    cookieDevice.status === "active" &&
    !isScheduleDisplayDevice(cookieDevice) &&
    !isForkliftLockEnabled(cookieDevice)
  ) {
    return cookieDevice;
  }

  const unlocked = await requireUnlockedDevice(request);
  if (unlocked.ok && unlocked.auth.kind === "device") {
    return unlocked.auth.device;
  }
  return null;
}
