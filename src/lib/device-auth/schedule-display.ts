const DISPLAY_READ_PATHS = new Set([
  "/api/bff/schedules",
  "/api/bff/schedule-members",
  "/api/bff/schedule-day-info",
  "/api/bff/schedule-emergencies",
  "/api/bff/schedules/revision",
  "/api/bff/schedules/month-lanes",
  "/api/bff/schedules/capabilities",
  "/api/bff/schedule-business-days",
  "/api/bff/held-works",
  "/api/bff/support-chat",
  "/api/bff/support-chat/image",
  "/api/bff/service-records",
  "/api/bff/service-records/export",
  "/api/bff/service-records/calendar",
]);

/** 閲覧専用でもお知らせの取得・確認のみ許可 */
const DISPLAY_ANNOUNCEMENT_GET = new Set(["/api/announcements/pending"]);
const DISPLAY_ANNOUNCEMENT_POST = new Set(["/api/announcements/ack"]);

export function isScheduleDisplayDevice(device: {
  access_mode?: string | null;
  status?: string;
} | null): boolean {
  return Boolean(device && device.access_mode === "schedule_display" && device.status !== "revoked");
}

/** 閲覧専用はチャットの既読更新だけPOSTできる。投稿はルート側でも拒否する。 */
const DISPLAY_SUPPORT_POST = new Set(["/api/bff/support-chat"]);

export function isScheduleDisplaySupportPost(method: string, pathname: string): boolean {
  return method.toUpperCase() === "POST" && DISPLAY_SUPPORT_POST.has(pathname);
}

/** 閲覧専用端末が呼べるのは、今日の配置表示に必要な読み取りだけ */
export function isScheduleDisplayReadAllowed(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== "GET") return false;
  return DISPLAY_READ_PATHS.has(pathname);
}

export function isScheduleDisplayAnnouncementAllowed(
  method: string,
  pathname: string
): boolean {
  const m = method.toUpperCase();
  if (m === "GET") return DISPLAY_ANNOUNCEMENT_GET.has(pathname);
  if (m === "POST") return DISPLAY_ANNOUNCEMENT_POST.has(pathname);
  return false;
}

export function requestPathname(request: Request): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return "";
  }
}
