import {
  getDeviceRegistrationDays,
  getDeviceTokenRotateDays,
  getForkliftTarget,
  getPasswordUnlockLockMinutes,
  getPasswordUnlockMaxAttempts,
  getRegistrationCodeTtlMinutes,
  getRegistrationLockMinutes,
  getRegistrationMaxAttempts,
  getSharedRegistrationCode,
  getUnlockAbsoluteHours,
  getUnlockIdleMinutes,
  getUnlockMaxAttempts,
  isSharedRegistrationCodeConfigured,
  UNLOCK_HEADER_NAME,
} from "@/lib/device-auth/config";
import {
  generateRegistrationCode,
  hashSecret,
  normalizeExternalLine,
  randomToken,
  safeEqualSecret,
} from "@/lib/device-auth/crypto";
import {
  normalizeExtensionInput,
  resolveExtensionEntry,
} from "@/lib/device-auth/extension-directory";
import { getDeviceStore } from "@/lib/device-auth/store";
import type {
  DeviceType,
  OwnershipType,
  RegisteredDevice,
  UnlockSession,
} from "@/lib/device-auth/types";
import {
  getSupabaseAnonKey,
  getSupabaseUrl,
  isSupabaseConfigured,
} from "@/lib/supabase/env";

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 3_600_000);
}

export type RegisterDeviceInput = {
  ownershipType: OwnershipType;
  externalLineNumber?: string;
  /** 内線 55（free_name）のとき必須。fixed ではサーバーがマスタ名を使う */
  personalDisplayName?: string;
  deviceType: DeviceType;
  deviceLabel?: string;
  registrationCode: string;
  clientIp: string;
};

export type RegisterDeviceResult =
  | { ok: true; deviceToken: string; device: RegisteredDevice }
  | { ok: false; code: "rate_limited" | "invalid" | "expired" | "conflict"; message: string; retryAfterSec?: number };

async function checkAndBumpRate(
  rateKey: string,
  maxAttempts: number,
  lockMinutes: number
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const store = getDeviceStore();
  const now = new Date();
  const existing = await store.getRate(rateKey);

  if (existing?.locked_until) {
    const until = new Date(existing.locked_until).getTime();
    if (until > now.getTime()) {
      return {
        allowed: false,
        retryAfterSec: Math.ceil((until - now.getTime()) / 1000),
      };
    }
  }

  const windowMs = 15 * 60_000;
  let attemptCount = 1;
  let windowStarted = now;

  if (existing) {
    const started = new Date(existing.window_started_at);
    if (now.getTime() - started.getTime() < windowMs) {
      attemptCount = existing.attempt_count + 1;
      windowStarted = started;
    }
  }

  const lockedUntil =
    attemptCount >= maxAttempts ? addMinutes(now, lockMinutes) : null;

  await store.upsertRate({
    rate_key: rateKey,
    attempt_count: attemptCount,
    window_started_at: windowStarted.toISOString(),
    locked_until: lockedUntil ? lockedUntil.toISOString() : null,
  });

  if (lockedUntil) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000),
    };
  }

  return { allowed: true };
}

export async function issueRegistrationCode(input: {
  ownershipType: OwnershipType;
  externalLineNumber?: string;
  deviceLabel?: string;
  deviceType?: DeviceType;
  createdBy: string;
}): Promise<{ code: string; expiresAt: string; id: string; hint: string }> {
  const store = getDeviceStore();
  const plain = generateRegistrationCode(10);
  const expiresAt = addMinutes(new Date(), getRegistrationCodeTtlMinutes());
  const line =
    input.ownershipType === "personal"
      ? normalizeExternalLine(input.externalLineNumber ?? "")
      : null;
  const label = (input.deviceLabel ?? "").trim();
  const deviceType = input.deviceType ?? null;

  if (input.ownershipType === "personal" && !line) {
    throw new Error("external_line_required");
  }
  if (input.ownershipType === "shared" && !label) {
    throw new Error("device_label_required");
  }

  const row = await store.insertCode({
    code_hash: hashSecret(plain),
    code_hint: plain.slice(-2),
    ownership_type: input.ownershipType,
    external_line_number: line,
    device_label: label,
    device_type: deviceType,
    expires_at: expiresAt.toISOString(),
    created_by: input.createdBy,
  });

  await store.addAudit({
    event_type: "code_issued",
    actor_user_id: input.createdBy,
    external_line_number: line,
    detail: {
      code_id: row.id,
      ownership_type: input.ownershipType,
      device_type: deviceType,
    },
  });

  return {
    code: plain,
    expiresAt: row.expires_at,
    id: row.id,
    hint: row.code_hint,
  };
}

export async function revokeRegistrationCode(input: {
  codeId: string;
  actorUserId: string;
}): Promise<boolean> {
  const store = getDeviceStore();
  const ok = await store.revokeCode(input.codeId);
  if (ok) {
    await store.addAudit({
      event_type: "code_revoked",
      actor_user_id: input.actorUserId,
      detail: { code_id: input.codeId },
    });
  }
  return ok;
}

export async function registerDevice(
  input: RegisterDeviceInput
): Promise<RegisterDeviceResult> {
  const store = getDeviceStore();
  const codePlain = input.registrationCode.trim();
  const line =
    input.ownershipType === "personal"
      ? normalizeExtensionInput(input.externalLineNumber ?? "")
      : null;
  const label = (input.deviceLabel ?? "").trim();
  const freeName = (input.personalDisplayName ?? "").trim();

  if (input.ownershipType === "personal" && !line) {
    return { ok: false, code: "invalid", message: "入力内容を確認してください。" };
  }
  if (input.ownershipType === "shared" && !label) {
    return { ok: false, code: "invalid", message: "入力内容を確認してください。" };
  }
  if (!codePlain) {
    return { ok: false, code: "invalid", message: "入力内容を確認してください。" };
  }

  if (!isSharedRegistrationCodeConfigured()) {
    return {
      ok: false,
      code: "invalid",
      message: "認証の設定が完了していません。",
    };
  }

  const ipRate = await checkAndBumpRate(
    `reg_ip:${hashSecret(input.clientIp)}`,
    getRegistrationMaxAttempts(),
    getRegistrationLockMinutes()
  );
  if (!ipRate.allowed) {
    return {
      ok: false,
      code: "rate_limited",
      message: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
      retryAfterSec: ipRate.retryAfterSec,
    };
  }

  if (line) {
    const lineRate = await checkAndBumpRate(
      `reg_line:${hashSecret(line)}`,
      getRegistrationMaxAttempts(),
      getRegistrationLockMinutes()
    );
    if (!lineRate.allowed) {
      return {
        ok: false,
        code: "rate_limited",
        message: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
        retryAfterSec: lineRate.retryAfterSec,
      };
    }
  }

  let expectedCode: string;
  try {
    expectedCode = getSharedRegistrationCode();
  } catch {
    return {
      ok: false,
      code: "invalid",
      message: "認証の設定が完了していません。",
    };
  }

  if (!safeEqualSecret(codePlain, expectedCode)) {
    return {
      ok: false,
      code: "invalid",
      message: "登録コードまたは入力内容を確認してください。",
    };
  }

  let registeredDisplayName = "";
  let deviceLabel = label;

  if (input.ownershipType === "personal") {
    const entry = await resolveExtensionEntry(line!);
    if (!entry || !entry.isActive) {
      return {
        ok: false,
        code: "invalid",
        message: "登録されていない内線番号です。番号を確認してください。",
      };
    }
    if (entry.kind === "free_name") {
      if (!freeName) {
        return {
          ok: false,
          code: "invalid",
          message: "氏名を入力してください。",
        };
      }
      registeredDisplayName = freeName;
      deviceLabel = freeName;
    } else {
      registeredDisplayName = entry.displayName;
      deviceLabel = entry.displayName;
    }
  }

  const deviceToken = randomToken(32);
  const expiresAt = addDays(new Date(), getDeviceRegistrationDays());

  const device = await store.insertDevice({
    token_hash: hashSecret(deviceToken),
    ownership_type: input.ownershipType,
    external_line_number: line,
    registered_display_name: registeredDisplayName,
    device_type: input.deviceType,
    device_label: deviceLabel,
    registered_by: null,
    expires_at: expiresAt.toISOString(),
  });

  await store.addAudit({
    event_type: "device_registered",
    actor_user_id: null,
    device_id: device.id,
    external_line_number: line,
    detail: {
      ownership_type: device.ownership_type,
      device_type: device.device_type,
      registration_mode: "shared_code",
      registered_display_name: registeredDisplayName || null,
    },
  });

  return { ok: true, deviceToken, device };
}

export async function resolveDeviceFromToken(
  deviceToken: string | undefined | null
): Promise<RegisteredDevice | null> {
  if (!deviceToken) return null;
  const store = getDeviceStore();
  const device = await store.findDeviceByTokenHash(hashSecret(deviceToken));
  if (!device) return null;
  if (device.status !== "active") return null;
  if (new Date(device.expires_at).getTime() < Date.now()) return null;
  return device;
}

export type UnlockResult =
  | { ok: true; unlockToken: string; rotatedDeviceToken?: string }
  | {
      ok: false;
      code: "requires_password" | "invalid" | "unauthorized" | "config";
      message: string;
    };

export function deviceRequiresPasswordUnlock(device: RegisteredDevice): boolean {
  return device.failed_unlock_attempts >= getUnlockMaxAttempts();
}

async function issueUnlockSessionForDevice(
  device: RegisteredDevice
): Promise<{ unlockToken: string; rotatedDeviceToken?: string }> {
  const store = getDeviceStore();
  const now = new Date();
  const unlockToken = randomToken(32);
  const idleExpires = addMinutes(now, getUnlockIdleMinutes());
  const absoluteExpires = addHours(now, getUnlockAbsoluteHours());

  await store.insertUnlockSession({
    device_id: device.id,
    session_token_hash: hashSecret(unlockToken),
    idle_expires_at: idleExpires.toISOString(),
    absolute_expires_at: absoluteExpires.toISOString(),
  });

  let rotatedDeviceToken: string | undefined;
  // 初回解除では回転しない（登録直後の Cookie を無効化しない）
  const lastUsed = device.last_used_at ? new Date(device.last_used_at) : null;
  const rotateAfter = addDays(
    lastUsed ?? new Date(device.registered_at),
    getDeviceTokenRotateDays()
  );
  const shouldRotate = Boolean(lastUsed) && now.getTime() >= rotateAfter.getTime();

  if (shouldRotate) {
    rotatedDeviceToken = randomToken(32);
    await store.updateDevice(device.id, {
      token_hash: hashSecret(rotatedDeviceToken),
      failed_unlock_attempts: 0,
      locked_until: null,
      last_used_at: now.toISOString(),
      expires_at: addDays(now, getDeviceRegistrationDays()).toISOString(),
    });
  } else {
    await store.updateDevice(device.id, {
      failed_unlock_attempts: 0,
      locked_until: null,
      last_used_at: now.toISOString(),
      expires_at: addDays(now, getDeviceRegistrationDays()).toISOString(),
    });
  }

  return { unlockToken, rotatedDeviceToken };
}

export async function attemptUnlock(input: {
  deviceToken: string | undefined | null;
  vehicle: string;
  x: number;
  y: number;
}): Promise<UnlockResult> {
  const store = getDeviceStore();
  const device = await resolveDeviceFromToken(input.deviceToken);
  if (!device) {
    return {
      ok: false,
      code: "unauthorized",
      message: "端末の登録を確認してください。",
    };
  }

  // 5回失敗後はイラスト再挑戦不可（ID・パスワード認証が必要）
  if (deviceRequiresPasswordUnlock(device)) {
    return {
      ok: false,
      code: "requires_password",
      message: "業務用のIDとパスワードで解除してください。",
    };
  }

  let target;
  try {
    target = getForkliftTarget();
  } catch {
    return {
      ok: false,
      code: "config",
      message: "認証の設定が完了していません。",
    };
  }

  const dx = (input.x - target.cx) / target.rx;
  const dy = (input.y - target.cy) / target.ry;
  const matched =
    input.vehicle === target.vehicle && dx * dx + dy * dy <= 1;

  if (!matched) {
    // 同時リクエストでも制限を回避しにくくする
    const latest = (await store.getDevice(device.id)) ?? device;
    if (deviceRequiresPasswordUnlock(latest)) {
      return {
        ok: false,
        code: "requires_password",
        message: "業務用のIDとパスワードで解除してください。",
      };
    }

    const attempts = latest.failed_unlock_attempts + 1;
    const max = getUnlockMaxAttempts();

    await store.updateDevice(device.id, {
      failed_unlock_attempts: attempts,
      locked_until: null,
    });

    if (attempts >= max) {
      await store.addAudit({
        event_type: "unlock_password_required",
        device_id: device.id,
        external_line_number: device.external_line_number,
        detail: { attempts },
      });
      return {
        ok: false,
        code: "requires_password",
        message: "業務用のIDとパスワードで解除してください。",
      };
    }

    return {
      ok: false,
      code: "invalid",
      message: "もう一度、いつもの位置に戻してください。",
    };
  }

  const issued = await issueUnlockSessionForDevice(device);
  return { ok: true, ...issued };
}

export type PasswordUnlockResult =
  | { ok: true; unlockToken: string; rotatedDeviceToken?: string }
  | {
      ok: false;
      code:
        | "unauthorized"
        | "not_required"
        | "invalid"
        | "rate_limited"
        | "forbidden"
        | "config";
      message: string;
      retryAfterSec?: number;
    };

/**
 * 5回不正解後のフォールバック解除。
 * Supabase Auth で検証するが、ブラウザへ Auth Cookie は残さない。
 */
export async function attemptPasswordUnlock(input: {
  deviceToken: string | undefined | null;
  email: string;
  password: string;
  clientIp: string;
}): Promise<PasswordUnlockResult> {
  const store = getDeviceStore();
  const device = await resolveDeviceFromToken(input.deviceToken);
  if (!device) {
    return {
      ok: false,
      code: "unauthorized",
      message: "端末の登録を確認してください。",
    };
  }
  if (device.status !== "active") {
    return {
      ok: false,
      code: "unauthorized",
      message: "端末の登録を確認してください。",
    };
  }
  if (!deviceRequiresPasswordUnlock(device)) {
    return {
      ok: false,
      code: "not_required",
      message: "イラストのロック画面から解除してください。",
    };
  }

  const email = input.email.trim();
  if (!email || !input.password) {
    return {
      ok: false,
      code: "invalid",
      message: "IDまたはパスワードが正しくありません。",
    };
  }

  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      code: "config",
      message: "認証の設定が完了していません。",
    };
  }

  const rateKey = `password_unlock:${device.id}`;
  const ipRateKey = `password_unlock_ip:${input.clientIp || "unknown"}`;
  const max = getPasswordUnlockMaxAttempts();
  const lockMin = getPasswordUnlockLockMinutes();
  const now = new Date();

  // 失敗時のみ回数を加算するため、先にロック状態だけ確認する
  for (const key of [rateKey, ipRateKey]) {
    const existing = await store.getRate(key);
    if (existing?.locked_until) {
      const until = new Date(existing.locked_until).getTime();
      if (until > now.getTime()) {
        return {
          ok: false,
          code: "rate_limited",
          message: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
          retryAfterSec: Math.ceil((until - now.getTime()) / 1000),
        };
      }
    }
  }

  const { createClient } = await import("@supabase/supabase-js");
  // persistSession: false → 端末に管理者/社員の Auth Cookie を残さない
  const authClient = createClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const bumpPasswordFail = async () => {
    // 端末単位は厳しめ、IP は緩め
    const deviceFail = await checkAndBumpRate(rateKey, max, lockMin);
    await checkAndBumpRate(ipRateKey, max * 2, lockMin);
    return deviceFail;
  };

  try {
    const { data: signInData, error: signInError } =
      await authClient.auth.signInWithPassword({
        email,
        password: input.password,
      });

    if (signInError || !signInData.user) {
      const rate = await bumpPasswordFail();
      await store.addAudit({
        event_type: "password_unlock_failed",
        device_id: device.id,
        external_line_number: device.external_line_number,
        detail: { reason: "invalid_credentials" },
      });
      if (!rate.allowed) {
        return {
          ok: false,
          code: "rate_limited",
          message: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
          retryAfterSec: rate.retryAfterSec,
        };
      }
      return {
        ok: false,
        code: "invalid",
        message: "IDまたはパスワードが正しくありません。",
      };
    }

    const { data: allowed, error: allowedError } =
      await authClient.rpc("is_app_user");

    if (allowedError || allowed !== true) {
      const rate = await bumpPasswordFail();
      await store.addAudit({
        event_type: "password_unlock_failed",
        device_id: device.id,
        external_line_number: device.external_line_number,
        detail: { reason: "not_app_user" },
      });
      if (!rate.allowed) {
        return {
          ok: false,
          code: "rate_limited",
          message: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
          retryAfterSec: rate.retryAfterSec,
        };
      }
      return {
        ok: false,
        code: "forbidden",
        message: "このアカウントは利用が許可されていません。",
      };
    }

    const userId = signInData.user.id;
    const issued = await issueUnlockSessionForDevice(device);

    await store.addAudit({
      event_type: "password_unlock_ok",
      actor_user_id: userId,
      device_id: device.id,
      external_line_number: device.external_line_number,
      detail: {},
    });

    // 成功時はパスワード解除のレートもリセット
    await store.upsertRate({
      rate_key: rateKey,
      attempt_count: 0,
      window_started_at: now.toISOString(),
      locked_until: null,
    });

    return { ok: true, ...issued };
  } finally {
    try {
      await authClient.auth.signOut({ scope: "local" });
    } catch {
      // 破棄失敗でも Cookie は元々付与していない
    }
  }
}

export async function resolveUnlockSession(
  unlockToken: string | undefined | null
): Promise<{ session: UnlockSession; device: RegisteredDevice } | null> {
  if (!unlockToken) return null;
  const store = getDeviceStore();
  const session = await store.findUnlockByHash(hashSecret(unlockToken));
  if (!session || session.revoked_at) return null;

  const now = Date.now();
  if (new Date(session.idle_expires_at).getTime() < now) return null;
  if (new Date(session.absolute_expires_at).getTime() < now) return null;

  const device = await store.getDevice(session.device_id);
  if (!device || device.status !== "active") return null;
  if (new Date(device.expires_at).getTime() < now) return null;
  if (device.locked_until && new Date(device.locked_until).getTime() > now) {
    return null;
  }

  // アイドル期限の延長
  const nextIdle = addMinutes(new Date(), getUnlockIdleMinutes());
  const absolute = new Date(session.absolute_expires_at);
  const idleExpiresAt =
    nextIdle.getTime() > absolute.getTime() ? absolute : nextIdle;

  await store.updateUnlockSession(session.id, {
    last_seen_at: new Date().toISOString(),
    idle_expires_at: idleExpiresAt.toISOString(),
  });

  await store.updateDevice(device.id, {
    last_used_at: new Date().toISOString(),
  });

  return { session, device };
}

export async function revokeUnlockToken(
  unlockToken: string | undefined | null
): Promise<void> {
  if (!unlockToken) return;
  const store = getDeviceStore();
  const session = await store.findUnlockByHash(hashSecret(unlockToken));
  if (!session || session.revoked_at) return;
  await store.updateUnlockSession(session.id, {
    revoked_at: new Date().toISOString(),
  });
}

export async function revokeDevice(input: {
  deviceId: string;
  actorUserId: string;
  reason: string;
}): Promise<boolean> {
  const store = getDeviceStore();
  const device = await store.getDevice(input.deviceId);
  if (!device || device.status === "revoked") return false;

  await store.updateDevice(input.deviceId, {
    status: "revoked",
    revoked_at: new Date().toISOString(),
    revoked_by: input.actorUserId,
    revoked_reason: input.reason,
  });
  await store.revokeUnlockSessionsForDevice(input.deviceId);
  await store.addAudit({
    event_type: "device_revoked",
    actor_user_id: input.actorUserId,
    device_id: input.deviceId,
    external_line_number: device.external_line_number,
    detail: { reason: input.reason },
  });
  return true;
}

export async function listRegisteredDevices(): Promise<RegisteredDevice[]> {
  return getDeviceStore().listDevices();
}

export async function updateDeviceLabel(input: {
  deviceId: string;
  deviceLabel: string;
  actorUserId: string;
}): Promise<RegisteredDevice | null> {
  const store = getDeviceStore();
  const device = await store.getDevice(input.deviceId);
  if (!device || device.status === "revoked") return null;
  const label = input.deviceLabel.trim();
  if (!label) throw new Error("device_label_required");
  const updated = await store.updateDevice(input.deviceId, {
    device_label: label,
  });
  await store.addAudit({
    event_type: "device_label_updated",
    actor_user_id: input.actorUserId,
    device_id: input.deviceId,
    external_line_number: device.external_line_number,
    detail: {},
  });
  return updated;
}

/** パスワード認証待ちを解除し、イラスト再挑戦を許可（業務解除はしない） */
export async function resetPasswordUnlockRequired(input: {
  deviceId: string;
  actorUserId: string;
}): Promise<RegisteredDevice | null> {
  const store = getDeviceStore();
  const device = await store.getDevice(input.deviceId);
  if (!device || device.status === "revoked") return null;
  const updated = await store.updateDevice(input.deviceId, {
    failed_unlock_attempts: 0,
    locked_until: null,
  });
  await store.addAudit({
    event_type: "password_unlock_reset",
    actor_user_id: input.actorUserId,
    device_id: input.deviceId,
    external_line_number: device.external_line_number,
    detail: { previous_attempts: device.failed_unlock_attempts },
  });
  return updated;
}

/**
 * QR 用クレーム解決。URL には opaque な code id のみ。
 * 平文コードは POST レスポンスでのみ返し、Referer へ載せない。
 * （同一 Node プロセス内の一時保持。本番マルチインスタンスでは要永続化）
 */
const gPlain = globalThis as typeof globalThis & {
  __zaikoPendingRegCodes?: Map<string, { code: string; expiresAt: number }>;
};

function pendingPlainCodes() {
  if (!gPlain.__zaikoPendingRegCodes) {
    gPlain.__zaikoPendingRegCodes = new Map();
  }
  return gPlain.__zaikoPendingRegCodes;
}

export function rememberIssuedPlainCode(codeId: string, code: string, expiresAtIso: string): void {
  pendingPlainCodes().set(codeId, {
    code,
    expiresAt: new Date(expiresAtIso).getTime(),
  });
}

export async function resolveRegistrationClaim(claimId: string): Promise<{
  ownershipType: OwnershipType;
  externalLineNumber: string | null;
  deviceLabel: string;
  deviceType: DeviceType | null;
  registrationCode: string | null;
  expiresAt: string;
} | null> {
  const store = getDeviceStore();
  const row = await store.getCode(claimId);
  if (!row || row.used_at || row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;

  const remembered = pendingPlainCodes().get(claimId);
  let registrationCode: string | null = null;
  if (remembered && remembered.expiresAt >= Date.now()) {
    registrationCode = remembered.code;
  }

  return {
    ownershipType: row.ownership_type,
    externalLineNumber: row.external_line_number,
    deviceLabel: row.device_label,
    deviceType: row.device_type,
    registrationCode,
    expiresAt: row.expires_at,
  };
}

export function readUnlockHeader(request: Request): string | null {
  return request.headers.get(UNLOCK_HEADER_NAME);
}
