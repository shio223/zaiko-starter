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
  if (pathname === LOGIN_PATH) return true;
  if (pathname === "/proto-lock") return true;
  if (pathname.startsWith("/admin")) return true;
  if (pathname.startsWith("/r/")) return true;
  if (pathname.startsWith("/api/")) return true;
  return false;
}

/** 端末認証が有効か（移行期間: 未ログインでも登録／ロック画面へ進める） */
function isDeviceAuthEnabled(): boolean {
  if (process.env.DEVICE_AUTH_DEV_STORE === "1" && process.env.NODE_ENV === "development") {
    return true;
  }
  return Boolean(
    process.env.DEVICE_AUTH_PEPPER &&
      process.env.DEVICE_AUTH_PEPPER.length >= 32 &&
      process.env.FORKLIFT_TARGET_X &&
      process.env.FORKLIFT_TARGET_Y &&
      process.env.FORKLIFT_TARGET_RX &&
      process.env.FORKLIFT_TARGET_RY
  );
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

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  return response;
}

/**
 * 移行期間の CSP（OCR / WASM / KEYENCE bridge を壊さない範囲）
 * 厳格化しすぎると onnxruntime-web / wasm / blob Worker が止まるため 'wasm-unsafe-eval' を許可
 */
function applySecurityHeaders(response: NextResponse): NextResponse {
  // 開発時のみ unsafe-eval を許可（Next.js webpack eval-source-map の hydration に必要）
  // 本番ビルドでは付けない（黒抜け・読み込み固着の原因になる eval ブロックを開発では避ける）
  const scriptSrc =
    process.env.NODE_ENV === "development"
      ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:"
      : "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:";

  const csp = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co http://127.0.0.1:8765 http://localhost:8765 blob:",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "same-origin");
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (process.env.NODE_ENV === "development" && pathname === "/proto-lock") {
    return applySecurityHeaders(withNoStore(NextResponse.next()));
  }

  if (!isSupabaseConfigured()) {
    if (pathname === LOGIN_PATH || pathname.startsWith("/api/") || isDeviceAuthEnabled()) {
      return applySecurityHeaders(NextResponse.next());
    }
    return new NextResponse(
      "認証の設定が完了していないため、アクセスできません。管理者に連絡してください。",
      {
        status: 503,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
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
      return applySecurityHeaders(
        withNoStore(copyCookies(response, NextResponse.redirect(url)))
      );
    }
    return applySecurityHeaders(withNoStore(response));
  }

  if (isPublicPath(pathname)) {
    if (request.method === "GET" && pathname === "/api/bff/support-chat/image") {
      return applySecurityHeaders(response);
    }
    return applySecurityHeaders(withNoStore(response));
  }

  // 既存ログイン（移行期間）
  if (userId && isAppUser) {
    return applySecurityHeaders(withNoStore(response));
  }

  if (userId && appUserCheckFailed) {
    await signOutInMiddleware(request, response);
    return applySecurityHeaders(
      withNoStore(copyCookies(response, redirectToLogin(request, "check_failed")))
    );
  }

  if (userId && !isAppUser) {
    await signOutInMiddleware(request, response);
    return applySecurityHeaders(
      withNoStore(copyCookies(response, redirectToLogin(request, "not_allowed")))
    );
  }

  // 端末認証モード: 未ログインでも登録／ロック画面へ進める
  if (isDeviceAuthEnabled()) {
    return applySecurityHeaders(withNoStore(response));
  }

  // 端末認証未設定時は従来どおりログイン必須
  if (!userId) {
    return applySecurityHeaders(
      withNoStore(copyCookies(response, redirectToLogin(request)))
    );
  }

  return applySecurityHeaders(withNoStore(response));
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|txt|woff|woff2|webmanifest)$).*)",
  ],
};
