/**
 * SmartPass手入力の権限。
 * 共用端末へ管理者権限は付けない。端末区分は Cookie の登録情報だけで判定する。
 */
import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import {
  requireUnlockedDevice,
  resolveAdmin,
} from "@/lib/device-auth/api-guard";
import { isScheduleDisplayDevice } from "@/lib/device-auth/schedule-display";
import type { RegisteredDevice } from "@/lib/device-auth/types";
import { smartpassManualEditAllowed } from "@/lib/smartpass/manual-permission";

export { smartpassManualEditAllowed };

export type SmartpassManualEditor = {
  deviceId: string;
  deviceLabel: string;
  ownershipType: "personal" | "shared";
  admin: boolean;
};

type AuthOk = { ok: true; editor: SmartpassManualEditor };
type AuthFail = { ok: false; response: NextResponse };

function jsonError(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function editorFromDevice(device: RegisteredDevice, admin: boolean): SmartpassManualEditor | null {
  if (
    !smartpassManualEditAllowed({
      status: device.status,
      accessMode: device.access_mode ?? "standard",
      ownershipType: device.ownership_type,
      admin,
    })
  ) {
    return null;
  }
  return {
    deviceId: device.id,
    deviceLabel: device.device_label,
    ownershipType: device.ownership_type,
    admin,
  };
}

/**
 * 手入力の保存と編集可否。
 * クライアントが送った端末区分は見ない。
 */
export async function requireSmartpassManualEditor(request: Request): Promise<AuthOk | AuthFail> {
  if (request.method.toUpperCase() !== "GET" && !isSameOriginRequest(request)) {
    return { ok: false, response: jsonError(403, "不正なリクエストです。") };
  }

  const deviceAuth = await requireUnlockedDevice(request);
  if (!deviceAuth.ok) return deviceAuth;
  if (deviceAuth.auth.kind !== "device") {
    return { ok: false, response: jsonError(401, "端末の登録を確認してください。") };
  }

  const device = deviceAuth.auth.device;
  if (isScheduleDisplayDevice(device)) {
    return { ok: false, response: jsonError(403, "この端末ではSmartPassを編集できません。") };
  }

  const admin = Boolean(await resolveAdmin(request));
  const editor = editorFromDevice(device, admin);
  if (!editor) {
    return { ok: false, response: jsonError(403, "この端末ではSmartPassを編集できません。") };
  }
  return { ok: true, editor };
}
