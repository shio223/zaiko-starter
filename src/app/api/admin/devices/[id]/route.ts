import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import { isForkliftLockEnabled } from "@/lib/device-auth/forklift-lock";
import {
  deviceRequiresPasswordUnlock,
  reassignActiveDevice,
  resetPasswordUnlockRequired,
  revokeDevice,
  setDeviceForkliftLockEnabled,
  setDeviceScheduleDisplay,
  updateDeviceLabel,
} from "@/lib/device-auth/service";
import { getDeviceStore } from "@/lib/device-auth/store";
import { auditWrite } from "@/lib/operation-log/hooks";
import type { RegisteredDevice } from "@/lib/device-auth/types";

function deviceAuditSnapshot(device: RegisteredDevice | null) {
  if (!device) return null;
  return {
    id: device.id,
    ownership_type: device.ownership_type,
    external_line_number: device.external_line_number,
    registered_display_name: device.registered_display_name ?? "",
    device_type: device.device_type,
    device_label: device.device_label,
    status: device.status,
    access_mode: device.access_mode ?? "standard",
    forklift_lock_enabled: device.forklift_lock_enabled ?? true,
    failed_unlock_attempts: device.failed_unlock_attempts,
  };
}

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "認証の設定が完了していません。" }, { status: 503 });
  }

  const { id } = await context.params;
  const device = await getDeviceStore().getDevice(id);
  if (!device) {
    return NextResponse.json({ error: "端末が見つかりません。" }, { status: 404 });
  }

  return NextResponse.json(
    {
      device: {
        id: device.id,
        ownershipType: device.ownership_type,
        externalLineNumber: device.external_line_number,
        deviceLabel: device.device_label,
        deviceType: device.device_type,
        status: device.status,
        registeredAt: device.registered_at,
        lastUsedAt: device.last_used_at,
        expiresAt: device.expires_at,
        failedUnlockAttempts: device.failed_unlock_attempts,
        requiresPassword: deviceRequiresPasswordUnlock(device),
        revokedAt: device.revoked_at,
        revokedReason: device.revoked_reason,
        scheduleDisplay: device.access_mode === "schedule_display",
        forkliftLockEnabled: isForkliftLockEnabled(device),
      },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (auth.auth.kind !== "admin") {
    return NextResponse.json({ error: "管理者権限が必要です。" }, { status: 403 });
  }

  const { id } = await context.params;
  let body: {
    deviceLabel?: string;
    resetPasswordUnlock?: boolean;
    scheduleDisplay?: boolean;
    forkliftLockEnabled?: boolean;
    reassign?: {
      ownershipType?: "personal" | "shared";
      externalLineNumber?: string;
      personalDisplayName?: string;
      deviceLabel?: string;
      confirmWarnings?: boolean;
    };
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const beforeDevice = deviceAuditSnapshot(await getDeviceStore().getDevice(id));

  try {
    if (body.reassign && typeof body.reassign === "object") {
      const ownershipType = body.reassign.ownershipType;
      if (ownershipType !== "personal" && ownershipType !== "shared") {
        return NextResponse.json({ error: "区分を選択してください。" }, { status: 400 });
      }
      const result = await reassignActiveDevice({
        deviceId: id,
        actorUserId: auth.auth.userId,
        ownershipType,
        externalLineNumber: body.reassign.externalLineNumber,
        personalDisplayName: body.reassign.personalDisplayName,
        deviceLabel: body.reassign.deviceLabel,
        confirmWarnings: body.reassign.confirmWarnings === true,
      });
      if (!result.ok) {
        const status =
          result.code === "not_found" ? 404 : result.code === "invalid" ? 400 : 409;
        return NextResponse.json(
          { error: result.message, code: result.code, warnings: result.warnings ?? [] },
          { status }
        );
      }
      const device = result.device;
      await auditWrite(request, {
        source: "admin",
        feature: "devices",
        action: "update",
        targetId: device.id,
        targetName: device.device_label || device.id,
        before: beforeDevice,
        after: deviceAuditSnapshot(device),
        summary: "端末の割当を変更",
      });
      return NextResponse.json(
        {
          ok: true,
          device: {
            id: device.id,
            ownershipType: device.ownership_type,
            externalLineNumber: device.external_line_number,
            registeredDisplayName: device.registered_display_name ?? "",
            deviceLabel: device.device_label,
            deviceType: device.device_type,
            status: device.status,
            registeredAt: device.registered_at,
            lastUsedAt: device.last_used_at,
            expiresAt: device.expires_at,
            failedUnlockAttempts: device.failed_unlock_attempts,
            requiresPassword: deviceRequiresPasswordUnlock(device),
            revokedAt: device.revoked_at,
            revokedReason: device.revoked_reason,
            scheduleDisplay: device.access_mode === "schedule_display",
            forkliftLockEnabled: isForkliftLockEnabled(device),
          },
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (body.resetPasswordUnlock === true) {
      const updated = await resetPasswordUnlockRequired({
        deviceId: id,
        actorUserId: auth.auth.userId,
      });
      if (!updated) {
        return NextResponse.json({ error: "端末が見つかりません。" }, { status: 404 });
      }
      await auditWrite(request, {
        source: "admin",
        feature: "devices",
        action: "update",
        targetId: id,
        targetName: updated.device_label || id,
        before: beforeDevice,
        after: deviceAuditSnapshot(updated),
        summary: "パスワード待ちを解除",
      });
      return NextResponse.json(
        { ok: true, requiresPassword: false, failedUnlockAttempts: 0 },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (typeof body.scheduleDisplay === "boolean") {
      const updated = await setDeviceScheduleDisplay({
        deviceId: id,
        enabled: body.scheduleDisplay,
        actorUserId: auth.auth.userId,
      });
      if (!updated) {
        return NextResponse.json({ error: "端末が見つかりません。" }, { status: 404 });
      }
      await auditWrite(request, {
        source: "admin",
        feature: "devices",
        action: "permission",
        targetId: id,
        targetName: updated.device_label || id,
        before: beforeDevice,
        after: deviceAuditSnapshot(updated),
        summary: body.scheduleDisplay ? "閲覧専用にする" : "通常端末に戻す",
      });
      return NextResponse.json(
        { ok: true, scheduleDisplay: updated.access_mode === "schedule_display" },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (typeof body.forkliftLockEnabled === "boolean") {
      const updated = await setDeviceForkliftLockEnabled({
        deviceId: id,
        enabled: body.forkliftLockEnabled,
        actorUserId: auth.auth.userId,
      });
      if (!updated) {
        return NextResponse.json({ error: "端末が見つかりません。" }, { status: 404 });
      }
      await auditWrite(request, {
        source: "admin",
        feature: "devices",
        action: "update",
        targetId: id,
        targetName: updated.device_label || id,
        before: beforeDevice,
        after: deviceAuditSnapshot(updated),
        summary: body.forkliftLockEnabled ? "フォークリフトロックを有効" : "フォークリフトロックを無効",
      });
      return NextResponse.json(
        { ok: true, forkliftLockEnabled: isForkliftLockEnabled(updated) },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (typeof body.deviceLabel === "string") {
      const updated = await updateDeviceLabel({
        deviceId: id,
        deviceLabel: body.deviceLabel,
        actorUserId: auth.auth.userId,
      });
      if (!updated) {
        return NextResponse.json({ error: "端末が見つかりません。" }, { status: 404 });
      }
      await auditWrite(request, {
        source: "admin",
        feature: "devices",
        action: "update",
        targetId: id,
        targetName: updated.device_label || id,
        before: beforeDevice,
        after: deviceAuditSnapshot(updated),
        summary: "端末名を変更",
      });
      return NextResponse.json(
        { ok: true, deviceLabel: updated.device_label },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json({ error: "更新内容がありません。" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "device_label_required") {
      return NextResponse.json({ error: "名称を入力してください。" }, { status: 400 });
    }
    return NextResponse.json({ error: "更新に失敗しました。" }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (auth.auth.kind !== "admin") {
    return NextResponse.json({ error: "管理者権限が必要です。" }, { status: 403 });
  }

  const { id } = await context.params;
  const beforeDevice = deviceAuditSnapshot(await getDeviceStore().getDevice(id));
  let reason = "管理者による登録解除";
  try {
    const body = (await request.json()) as { reason?: string };
    if (body.reason?.trim()) reason = body.reason.trim();
  } catch {
    // reason 任意
  }

  const ok = await revokeDevice({
    deviceId: id,
    actorUserId: auth.auth.userId,
    reason,
  });
  if (!ok) {
    return NextResponse.json({ error: "端末が見つかりません。" }, { status: 404 });
  }
  const afterDevice = deviceAuditSnapshot(await getDeviceStore().getDevice(id));
  await auditWrite(request, {
    source: "admin",
    feature: "devices",
    action: "delete",
    targetId: id,
    targetName: beforeDevice?.device_label || id,
    before: beforeDevice,
    after: afterDevice,
    summary: reason,
  });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
