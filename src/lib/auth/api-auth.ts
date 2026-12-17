/**
 * API Route 用の認証・認可・同一オリジン（CSRF）確認
 *
 * - Cookie の有無だけでは判定しない（getUser() で Auth サーバー確認）
 * - is_app_user() が true のときだけ許可
 * - 判定完了前に service_role 業務処理を呼ばないこと（呼び出し側の責務）
 */
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export type ApiAuthUser = {
  userId: string;
};

type AuthOk = { ok: true; user: ApiAuthUser };
type AuthFail = { ok: false; response: NextResponse };

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** クライアントへ返す共通メッセージ（内部情報は含めない） */
const MSG = {
  unauthorized: "ログインが必要です。",
  forbidden: "このアプリを利用する権限がありません。",
  csrf: "不正なリクエストです。",
  authConfig: "認証の設定が完了していません。",
  authUnavailable: "認証を確認できませんでした。しばらくしてから再度お試しください。",
} as const;

function jsonError(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status });
}

function isLocalHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/**
 * リクエストの到達先オリジンと、ブラウザが送った Origin/Referer を照合する。
 * localhost と 127.0.0.1 は開発時のみ同一扱い（ポート・プロトコル一致時）。
 */
export function isSameOriginRequest(request: Request): boolean {
  let expected: URL;
  try {
    expected = new URL(request.url);
  } catch {
    return false;
  }

  const originHeader = request.headers.get("origin");
  if (originHeader) {
    return originsCompatible(originHeader, expected);
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return originsCompatible(new URL(referer).origin, expected);
    } catch {
      return false;
    }
  }

  // 更新系で Origin/Referer が無い場合は拒否（クロスサイト送信の緩和）
  return false;
}

function originsCompatible(candidateOrigin: string, expected: URL): boolean {
  let candidate: URL;
  try {
    candidate = new URL(candidateOrigin);
  } catch {
    return false;
  }

  if (candidate.origin === expected.origin) {
    return true;
  }

  if (process.env.NODE_ENV === "production") {
    return false;
  }

  // 開発: http://localhost:3000 ↔ http://127.0.0.1:3000
  return (
    candidate.protocol === expected.protocol &&
    candidate.port === expected.port &&
    isLocalHostname(candidate.hostname) &&
    isLocalHostname(expected.hostname)
  );
}

/**
 * 業務 API 用。成功時のみ呼び出し側で service_role 処理を実行すること。
 *
 * 移行期間:
 *   1) 既存 Supabase Auth + is_app_user（旧ログイン）
 *   2) 登録端末 Cookie + 解除トークン（新ロック）
 * Cookie の有無だけでは通さない。
 */
export async function requireAppApiUser(request: Request): Promise<AuthOk | AuthFail> {
  if (MUTATING_METHODS.has(request.method.toUpperCase())) {
    if (!isSameOriginRequest(request)) {
      return { ok: false, response: jsonError(403, MSG.csrf) };
    }
  }

  // 1) 既存ログイン（移行期間）。正式切替後は DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1 で無効化
  const { isLegacyLoginBypassDisabled } = await import("@/lib/device-auth/config");
  if (!isLegacyLoginBypassDisabled() && isSupabaseConfigured()) {
    try {
      const supabase = await createServerSupabaseClient();
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (!userError && user) {
        const { data: allowed, error: allowedError } = await supabase.rpc("is_app_user");
        if (!allowedError && allowed === true) {
          return { ok: true, user: { userId: user.id } };
        }
        if (allowedError) {
          return { ok: false, response: jsonError(503, MSG.authUnavailable) };
        }
      }
    } catch {
      // 端末認証へフォールバック
    }
  }

  // 2) 閲覧専用端末は、登録が有効なあいだ今日の配置の読み取りだけを許可する
  try {
    const { resolveScheduleDisplayDevice } = await import("@/lib/device-auth/api-guard");
    const displayDevice = await resolveScheduleDisplayDevice(request);
    if (displayDevice) {
      const { isScheduleDisplayReadAllowed, isScheduleDisplaySupportPost, requestPathname } =
        await import("@/lib/device-auth/schedule-display");
      const pathname = requestPathname(request);
      if (
        !isScheduleDisplayReadAllowed(request.method, pathname) &&
        !isScheduleDisplaySupportPost(request.method, pathname)
      ) {
        return { ok: false, response: jsonError(403, MSG.forbidden) };
      }
      return { ok: true, user: { userId: `device:${displayDevice.id}` } };
    }
  } catch {
    // 閲覧専用判定に失敗した場合は通常の端末認証へ進む
  }

  // 3) 端末登録 + ロック解除（管理者セッションは業務解除に流用しない）
  try {
    const { requireUnlockedDevice } = await import("@/lib/device-auth/api-guard");
    const deviceAuth = await requireUnlockedDevice(request);
    if (deviceAuth.ok && deviceAuth.auth.kind === "device") {
      const { isScheduleDisplayDevice } = await import("@/lib/device-auth/schedule-display");
      if (isScheduleDisplayDevice(deviceAuth.auth.device)) {
        return { ok: false, response: jsonError(403, MSG.forbidden) };
      }
      return { ok: true, user: { userId: `device:${deviceAuth.auth.device.id}` } };
    }
    if (!deviceAuth.ok && deviceAuth.response.status === 403) {
      return deviceAuth;
    }
  } catch {
    // 設定不足時は下のメッセージへ
  }

  if (!isSupabaseConfigured()) {
    return { ok: false, response: jsonError(503, MSG.authConfig) };
  }

  return { ok: false, response: jsonError(401, MSG.unauthorized) };
}
