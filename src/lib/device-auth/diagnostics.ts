import { hashSecret } from "@/lib/device-auth/crypto";
import { getDeviceStore } from "@/lib/device-auth/store";
import type { RegisteredDevice } from "@/lib/device-auth/types";

/** 端末登録画面に戻る理由。Cookie やトークンの値は含めない。 */
export type DeviceAuthDiagnosticReason =
  | "no_cookie"
  | "token_mismatch"
  | "expired"
  | "revoked"
  | "api_error"
  | "network_error";

export type DeviceTokenState = "active" | DeviceAuthDiagnosticReason;

const HOUR_MS = 60 * 60 * 1000;

export function classifyDeviceTokenState(input: {
  tokenPresent: boolean;
  device: Pick<RegisteredDevice, "status" | "expires_at"> | null;
  nowMs?: number;
}): DeviceTokenState {
  if (!input.tokenPresent) return "no_cookie";
  if (!input.device) return "token_mismatch";
  if (input.device.status !== "active") return "revoked";
  const now = input.nowMs ?? Date.now();
  if (new Date(input.device.expires_at).getTime() < now) return "expired";
  return "active";
}

export function browserKindFromUserAgent(ua: string): "edge" | "chrome" | "firefox" | "safari" | "other" {
  const sample = ua.slice(0, 400);
  if (/Edg\/|Edge\//.test(sample)) return "edge";
  if (/Chrome\/|CriOS\//.test(sample)) return "chrome";
  if (/Firefox\/|FxiOS\//.test(sample)) return "firefox";
  if (/Safari\//.test(sample)) return "safari";
  return "other";
}

export function displayModeFromHeader(value: string | null): "browser" | "standalone" {
  return value === "standalone" ? "standalone" : "browser";
}

export async function inspectDeviceToken(token: string | null | undefined): Promise<{
  reason: DeviceTokenState;
  device: RegisteredDevice | null;
}> {
  if (!token) return { reason: "no_cookie", device: null };
  const device = await getDeviceStore().findDeviceByTokenHash(hashSecret(token));
  const reason = classifyDeviceTokenState({ tokenPresent: true, device });
  return { reason, device };
}

function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || "unknown";
  return request.headers.get("x-real-ip") ?? "unknown";
}

/** 同じ理由は1時間に1回まで。失敗しても認証処理は止めない。 */
export async function recordDeviceDiagnostic(input: {
  request: Request;
  reason: DeviceAuthDiagnosticReason;
  device?: RegisteredDevice | null;
}): Promise<void> {
  try {
    const store = getDeviceStore();
    const device = input.device ?? null;
    const knownDevice = device && input.reason !== "no_cookie" && input.reason !== "token_mismatch";
    const display = displayModeFromHeader(input.request.headers.get("x-zaiko-display-mode"));
    const subject = knownDevice && device ? device.id : hashSecret(clientIp(input.request)).slice(0, 16);
    const rateKey = `device_diag:${input.reason}:${subject}:${display}`.slice(0, 200);
    const now = new Date();
    const existing = await store.getRate(rateKey);
    if (existing) {
      const started = new Date(existing.window_started_at).getTime();
      if (now.getTime() - started < HOUR_MS) return;
    }
    await store.upsertRate({
      rate_key: rateKey,
      attempt_count: 1,
      window_started_at: now.toISOString(),
      locked_until: null,
    });
    await store.addAudit({
      event_type: "device_auth_diagnostic",
      actor_user_id: null,
      device_id: knownDevice && device ? device.id : null,
      external_line_number: knownDevice && device ? device.external_line_number : null,
      detail: {
        reason: input.reason,
        browser: browserKindFromUserAgent(input.request.headers.get("user-agent") ?? ""),
        display_mode: display,
      },
    });
  } catch {
    // 診断の記録失敗でログインや登録を止めない
  }
}
