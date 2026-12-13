const DISPLAY_READ_PATHS = new Set([
  "/api/bff/schedules",
  "/api/bff/schedule-members",
  "/api/bff/schedule-day-info",
  "/api/bff/schedule-emergencies",
  "/api/bff/schedules/revision",
  "/api/bff/schedules/capabilities",
  "/api/bff/schedule-business-days",
]);

export function isScheduleDisplayDevice(device: {
  access_mode?: string | null;
  status?: string;
} | null): boolean {
  return Boolean(device && device.access_mode === "schedule_display" && device.status !== "revoked");
}

/** 閲覧専用端末が呼べるのは、今日の配置表示に必要な読み取りだけ */
export function isScheduleDisplayReadAllowed(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== "GET") return false;
  return DISPLAY_READ_PATHS.has(pathname);
}

export function requestPathname(request: Request): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return "";
  }
}
