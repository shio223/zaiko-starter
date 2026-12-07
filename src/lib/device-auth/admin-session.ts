/**
 * 管理者セッション補助（DEV 専用フォールバックを含む）
 * 本番では Supabase Auth + is_app_admin のみ。
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  getDeviceAuthPepper,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";

export const ADMIN_DEV_COOKIE = "zaiko_admin_dev";

function sign(payload: string): string {
  return createHmac("sha256", getDeviceAuthPepper()).update(payload).digest("base64url");
}

export function createDevAdminCookieValue(userId: string, ttlMinutes = 120): string {
  const exp = Date.now() + ttlMinutes * 60_000;
  const body = `${userId}.${exp}`;
  return `${body}.${sign(body)}`;
}

export function readDevAdminUserId(cookieHeader: string | null): string | null {
  if (!isDeviceAuthDevStoreEnabled() || !cookieHeader) return null;
  const parts = cookieHeader.split(/;\s*/);
  let raw: string | null = null;
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq) === ADMIN_DEV_COOKIE) {
      raw = decodeURIComponent(part.slice(eq + 1));
      break;
    }
  }
  if (!raw) return null;
  const segs = raw.split(".");
  if (segs.length !== 3) return null;
  const [userId, expStr, sig] = segs;
  const body = `${userId}.${expStr}`;
  const expected = sign(body);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return null;
  return userId;
}

export function isDevAdminCredentials(email: string, password: string): boolean {
  if (!isDeviceAuthDevStoreEnabled()) return false;
  const expectedEmail = process.env.DEVICE_AUTH_DEV_ADMIN_EMAIL ?? "admin@local.dev";
  const expectedPassword = process.env.DEVICE_AUTH_DEV_ADMIN_PASSWORD ?? "admin-local-dev";
  return (
    email.trim().toLowerCase() === expectedEmail.toLowerCase() &&
    password === expectedPassword
  );
}

export const DEV_ADMIN_USER_ID = "00000000-0000-4000-8000-0000000000ad";
