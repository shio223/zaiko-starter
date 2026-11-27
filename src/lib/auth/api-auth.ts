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
 * 順序: 設定確認 → getUser() → is_app_user() →（更新系）同一オリジン確認
 * Cookie の有無だけでは通さない。認可失敗より先に本人確認する。
 */
export async function requireAppApiUser(request: Request): Promise<AuthOk | AuthFail> {
  if (!isSupabaseConfigured()) {
    return { ok: false, response: jsonError(503, MSG.authConfig) };
  }

  let supabase;
  try {
    supabase = await createServerSupabaseClient();
  } catch {
    return { ok: false, response: jsonError(503, MSG.authConfig) };
  }

  let userId: string | null = null;
  try {
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return { ok: false, response: jsonError(401, MSG.unauthorized) };
    }
    userId = user.id;
  } catch {
    return { ok: false, response: jsonError(503, MSG.authUnavailable) };
  }

  try {
    const { data: allowed, error: allowedError } = await supabase.rpc("is_app_user");

    if (allowedError) {
      // 許可判定不能時は業務処理に進まない
      return { ok: false, response: jsonError(503, MSG.authUnavailable) };
    }

    if (allowed !== true) {
      return { ok: false, response: jsonError(403, MSG.forbidden) };
    }
  } catch {
    return { ok: false, response: jsonError(503, MSG.authUnavailable) };
  }

  if (MUTATING_METHODS.has(request.method.toUpperCase())) {
    if (!isSameOriginRequest(request)) {
      return { ok: false, response: jsonError(403, MSG.csrf) };
    }
  }

  return { ok: true, user: { userId: userId! } };
}
