/**
 * 業務 API / 管理 API の認可ガード
 * - 一般: 登録端末 Cookie + 解除トークン（ヘッダー）
 * - 管理者: Supabase Auth + is_app_admin()
 */
import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import { getDeviceCookieName } from "@/lib/device-auth/cookies";
import {
  resolveDeviceFromToken,
  resolveUnlockCredential,
} from "@/lib/device-auth/service";
import type { RegisteredDevice } from "@/lib/device-auth/types";
import { isForkliftLockEnabled } from "@/lib/device-auth/forklift-lock";
import { isScheduleDisplayDevice } from "@/lib/device-auth/schedule-display";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type AuthorizedDevice = {
  kind: "device";
  device: RegisteredDevice;
  unlockSessionId: string;
};

export type AuthorizedAdmin = {
  kind: "admin";
  userId: string;
};

export type AuthOk = { ok: true; auth: AuthorizedDevice | AuthorizedAdmin };
export type AuthFail = { ok: false; response: NextResponse };

function jsonError(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function readDeviceCookie(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const name = getDeviceCookieName();
  const parts = cookie.split(/;\s*/);
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq) === name) {
      return decodeURIComponent(part.slice(eq + 1));
    }
  }
  return null;
}

/** 管理者セッションの有無（BFF の canEdit 判定など）。業務解除には使わない */
export async function resolveAdmin(request?: Request): Promise<AuthorizedAdmin | null> {
  // 開発専用: 署名付き管理者 Cookie（本番では無効）
  if (request && isDeviceAuthDevStoreEnabled()) {
    try {
      const { readDevAdminUserId } = await import("@/lib/device-auth/admin-session");
      const devId = readDevAdminUserId(request.headers.get("cookie"));
      if (devId) {
        return { kind: "admin", userId: devId };
      }
    } catch {
      // pepper 未設定など
    }
  }

  if (!isSupabaseConfigured()) return null;
  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error || !user) return null;

    const { data: isAdmin, error: adminError } = await supabase.rpc("is_app_admin");
    if (adminError) {
      // 025 未適用時: is_app_user へのフォールバックはしない（全員 admin 化を防ぐ）
      return null;
    }
    if (isAdmin === true) {
      return { kind: "admin", userId: user.id };
    }
    return null;
  } catch {
    return null;
  }
}

/** 閲覧専用端末。登録が有効なら、解除セッションがなくても判定できる */
export async function resolveScheduleDisplayDevice(
  request: Request
): Promise<RegisteredDevice | null> {
  const device = await resolveDeviceFromToken(readDeviceCookie(request));
  if (!device || !isScheduleDisplayDevice(device)) return null;
  return device;
}

/** 業務 API: 解除済み端末のみ（管理者セッションは流用しない） */
export async function requireUnlockedDevice(
  request: Request
): Promise<AuthOk | AuthFail> {
  if (MUTATING.has(request.method.toUpperCase()) && !isSameOriginRequest(request)) {
    return { ok: false, response: jsonError(403, "不正なリクエストです。") };
  }

  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return {
      ok: false,
      response: jsonError(503, "認証の設定が完了していません。"),
    };
  }

  const deviceToken = readDeviceCookie(request);
  const cookieDevice = await resolveDeviceFromToken(deviceToken);

  // ロックOFFの通常端末: 有効な端末登録だけで業務 API を許可（閲覧専用は別経路）
  if (
    cookieDevice &&
    cookieDevice.status === "active" &&
    !isScheduleDisplayDevice(cookieDevice) &&
    !isForkliftLockEnabled(cookieDevice)
  ) {
    return {
      ok: true,
      auth: {
        kind: "device",
        device: cookieDevice,
        unlockSessionId: "",
      },
    };
  }

  const resolved = await resolveUnlockCredential(request);
  if (!resolved.inspection.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "ロック解除が必要です。", reason: resolved.inspection.reason },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  if (!cookieDevice || cookieDevice.id !== resolved.inspection.device.id) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "端末の登録を確認してください。", reason: "device_mismatch" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  return {
    ok: true,
    auth: {
      kind: "device",
      device: resolved.inspection.device,
      unlockSessionId: resolved.inspection.session.id,
    },
  };
}

/** @deprecated 業務 API では requireUnlockedDevice を使う */
export async function requireUnlockedOrAdmin(
  request: Request
): Promise<AuthOk | AuthFail> {
  return requireUnlockedDevice(request);
}

/** 管理 API: 管理者のみ（フォークリフト解除では不可） */
export async function requireAdmin(request: Request): Promise<AuthOk | AuthFail> {
  if (MUTATING.has(request.method.toUpperCase()) && !isSameOriginRequest(request)) {
    return { ok: false, response: jsonError(403, "不正なリクエストです。") };
  }

  const admin = await resolveAdmin(request);
  if (!admin) {
    return {
      ok: false,
      response: jsonError(403, "管理者権限が必要です。"),
    };
  }
  return { ok: true, auth: admin };
}

export function getDeviceTokenFromRequest(request: Request): string | null {
  return readDeviceCookie(request);
}
