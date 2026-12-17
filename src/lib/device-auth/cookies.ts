import {
  DEVICE_COOKIE_NAME,
  UNLOCK_COOKIE_NAME,
  getDeviceRegistrationDays,
} from "@/lib/device-auth/config";

export function getDeviceCookieName(): string {
  return DEVICE_COOKIE_NAME;
}

export function getDeviceCookieOptions(maxAgeSec?: number) {
  const days = getDeviceRegistrationDays();
  const maxAge = maxAgeSec ?? days * 24 * 60 * 60;
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
    // Max-Age に加えて Expires も出す。iOS が Max-Age だけを落とすのを避ける。期限は同じ。
    expires: new Date(Date.now() + maxAge * 1000),
  };
}

export function getUnlockCookieName(): string {
  return UNLOCK_COOKIE_NAME;
}

export function getUnlockCookieOptions(maxAgeSec: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSec,
  };
}

export function getClearedUnlockCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: 0,
  };
}
