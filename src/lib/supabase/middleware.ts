/**
 * middleware 用: セッション Cookie の更新と getUser() による本人確認
 */
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseAnonKey, getSupabaseUrl } from "@/lib/supabase/env";

export type MiddlewareAuthResult = {
  response: NextResponse;
  userId: string | null;
  /** is_app_user() の結果。未ログイン時は false */
  isAppUser: boolean;
  /** RPC 失敗など判定不能時 */
  appUserCheckFailed: boolean;
};

function createAuthResponse(request: NextRequest): NextResponse {
  return NextResponse.next({
    request: {
      headers: request.headers,
    },
  });
}

/** response に載っている Cookie をリダイレクト先へ引き継ぐ */
export function copyCookies(from: NextResponse, to: NextResponse): NextResponse {
  from.cookies.getAll().forEach((cookie) => {
    to.cookies.set(cookie.name, cookie.value);
  });
  return to;
}

export async function updateSessionAndGetUser(
  request: NextRequest
): Promise<MiddlewareAuthResult> {
  let response = createAuthResponse(request);

  const supabase = createServerClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        response = createAuthResponse(request);
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, options);
        });
      },
    },
  });

  // Cookie の有無だけでなく Auth サーバー側でユーザーを検証する
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return {
      response,
      userId: null,
      isAppUser: false,
      appUserCheckFailed: false,
    };
  }

  const { data: allowed, error: allowedError } = await supabase.rpc("is_app_user");

  if (allowedError) {
    return {
      response,
      userId: user.id,
      isAppUser: false,
      appUserCheckFailed: true,
    };
  }

  return {
    response,
    userId: user.id,
    isAppUser: allowed === true,
    appUserCheckFailed: false,
  };
}

/** 許可されていないセッションを破棄する（渡した response の Cookie を更新） */
export async function signOutInMiddleware(
  request: NextRequest,
  response: NextResponse
): Promise<void> {
  const supabase = createServerClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => {
          request.cookies.set(name, value);
          response.cookies.set(name, value, options);
        });
      },
    },
  });

  // この端末のセッションのみ破棄（共有アカウントの他端末には影響させない）
  await supabase.auth.signOut({ scope: "local" });
}
