import { resolveAdmin, resolveScheduleDisplayDevice } from "@/lib/device-auth/api-guard";
import { resolveDeviceFromToken } from "@/lib/device-auth/service";
import { getDeviceCookieName } from "@/lib/device-auth/cookies";
import { resolvePersonIdentity } from "@/lib/device-auth/person-identity";
import type { RegisteredDevice } from "@/lib/device-auth/types";
import type { OperationActor, OperationSource } from "@/lib/operation-log/types";

function readDeviceCookie(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const name = getDeviceCookieName();
  for (const part of cookie.split(/;\s*/)) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq) === name) return decodeURIComponent(part.slice(eq + 1));
  }
  return null;
}

async function actorFromDevice(
  device: RegisteredDevice,
  source: OperationSource
): Promise<OperationActor> {
  const deviceName = (device.device_label || "").trim() || "（名称なし）";
  const extension = (device.external_line_number || "").trim() || null;
  if (device.ownership_type === "shared") {
    return {
      source,
      deviceId: device.id,
      deviceName,
      extensionNumber: extension,
      operatorName: null,
      operatorIdentified: false,
      ownershipType: "shared",
      actorUserId: null,
    };
  }

  const person = await resolvePersonIdentity(device);
  const operatorName = (person?.label || device.registered_display_name || "").trim() || null;
  return {
    source,
    deviceId: device.id,
    deviceName,
    extensionNumber: extension,
    operatorName,
    operatorIdentified: Boolean(operatorName),
    ownershipType: "personal",
    actorUserId: null,
  };
}

export function systemActor(source: OperationSource = "system"): OperationActor {
  return {
    source,
    deviceId: null,
    deviceName: "",
    extensionNumber: null,
    operatorName: null,
    operatorIdentified: false,
    ownershipType: null,
    actorUserId: null,
  };
}

export async function resolveOperationActor(
  request: Request,
  preferred?: OperationSource
): Promise<OperationActor> {
  if (preferred === "admin") {
    const admin = await resolveAdmin(request);
    if (admin) {
      return {
        source: "admin",
        deviceId: null,
        deviceName: "",
        extensionNumber: null,
        operatorName: "管理者",
        operatorIdentified: true,
        ownershipType: null,
        actorUserId: admin.userId,
      };
    }
  }

  const display = await resolveScheduleDisplayDevice(request);
  const device = display ?? (await resolveDeviceFromToken(readDeviceCookie(request)));

  if (device && preferred !== "admin") {
    return actorFromDevice(device, preferred === "auto_sync" ? "auto_sync" : "device");
  }

  const admin = await resolveAdmin(request);
  if (admin) {
    return {
      source: "admin",
      deviceId: null,
      deviceName: "",
      extensionNumber: null,
      operatorName: "管理者",
      operatorIdentified: true,
      ownershipType: null,
      actorUserId: admin.userId,
    };
  }

  return systemActor(preferred ?? "system");
}

export function actorScopeOf(actor: OperationActor): string | null {
  if (actor.source === "admin" && actor.actorUserId) return `admin:${actor.actorUserId}`;
  if (actor.deviceId) return `device:${actor.deviceId}`;
  if (actor.actorUserId) return `admin:${actor.actorUserId}`;
  return null;
}

export function scopedIdempotencyKey(actor: OperationActor, key: string | null): string | null {
  if (!key) return null;
  const scope = actorScopeOf(actor);
  if (!scope) return key.slice(0, 180);
  return `${scope}:${key}`.slice(0, 180);
}

export function readIdempotencyKey(request: Request | undefined, suffix?: string): string | null {
  if (!request) return null;
  const header = (request.headers.get("idempotency-key") || "").trim();
  if (!header) return null;
  if (suffix) return `${header}:${suffix}`.slice(0, 180);
  return header.slice(0, 180);
}

export function newCorrelationId(): string {
  return crypto.randomUUID();
}

const correlationByRequest = new WeakMap<Request, string>();

/** 同じリクエスト内の親操作と自動同期を、同じ関連操作IDで結ぶ */
export function correlationIdFor(request?: Request): string {
  if (!request) return newCorrelationId();
  const existing = correlationByRequest.get(request);
  if (existing) return existing;
  const id = newCorrelationId();
  correlationByRequest.set(request, id);
  return id;
}
