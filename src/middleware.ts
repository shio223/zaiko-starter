import { NextResponse, type NextRequest } from "next/server";
import { getSafeRedirectPath } from "@/lib/auth/safe-redirect";
import {
  copyCookies,
  signOutInMiddleware,
  updateSessionAndGetUser,
} from "@/lib/supabase/middleware";
import { isSupabaseConfigured } from "@/lib/supabase/env";

const LOGIN_PATH = "/login";

function isPublicPath(pathname: string): boolean {
  if (pathname === LOGIN_PATH) {
    return true;
  }
  // API は HTML リダイレクトせず、各 Route Handler で JSON の 401/403 を返す
  if (pathname.startsWith("/api/")) {
    return true;
  }
  return false;
}

function redirectToLogin(request: NextRequest, reason?: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = LOGIN_PATH;
  url.search = "";

  const nextPath = getSafeRedirectPath(
    `${request.nextUrl.pathname}${request.nextUrl.search}`
  );
  if (nextPath !== "/") {
    url.searchParams.set("next", nextPath);
  }
  if (reason) {
    url.searchParams.set("error", reason);
  }

  return NextResponse.redirect(url);
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 環境変数が無い場合は認証をスキップせず拒否する（fail-closed）。
  // /login と /api は各自が設定不備を表示・503 で応答する。
  if (!isSupabaseConfigured()) {
    if (pathname === LOGIN_PATH || pathname.startsWith("/api/")) {
      return NextResponse.next();
    }
    return new NextResponse(
      "認証の設定が完了していないため、アクセスできません。管理者に連絡してください。",
      {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      }
    );
  }

  const auth = await updateSessionAndGetUser(request);
  const { response, userId, isAppUser, appUserCheckFailed } = auth;

  if (pathname === LOGIN_PATH) {
    if (userId && isAppUser) {
      const nextPath = getSafeRedirectPath(request.nextUrl.searchParams.get("next"));
      const url = request.nextUrl.clone();
      url.pathname = nextPath;
      url.search = "";
      return copyCookies(response, NextResponse.redirect(url));
    }
    return response;
  }

  if (isPublicPath(pathname)) {
    return response;
  }

  if (!userId) {
    return copyCookies(response, redirectToLogin(request));
  }

  if (appUserCheckFailed) {
    await signOutInMiddleware(request, response);
    return copyCookies(response, redirectToLogin(request, "check_failed"));
  }

  if (!isAppUser) {
    await signOutInMiddleware(request, response);
    return copyCookies(response, redirectToLogin(request, "not_allowed"));
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|txt|woff|woff2)$).*)",
  ],
};
