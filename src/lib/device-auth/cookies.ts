import {
  DEVICE_COOKIE_NAME,
  getDeviceRegistrationDays,
} from "@/lib/device-auth/config";

export function getDeviceCookieName(): string {
  return DEVICE_COOKIE_NAME;
}

export function getDeviceCookieOptions(maxAgeSec?: number) {
  const days = getDeviceRegistrationDays();
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSec ?? days * 24 * 60 * 60,
  };
}
