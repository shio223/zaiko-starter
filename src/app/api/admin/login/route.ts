import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import {
  ADMIN_DEV_COOKIE,
  createDevAdminCookieValue,
  DEV_ADMIN_USER_ID,
  isDevAdminCredentials,
} from "@/lib/device-auth/admin-session";
import {
  getRegistrationLockMinutes,
  getRegistrationMaxAttempts,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import { getDeviceStore } from "@/lib/device-auth/store";
import {
  createServerSupabaseClient,
} from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || "unknown";
  return request.headers.get("x-real-ip") ?? "unknown";
}

async function bumpFail(ip: string): Promise<{ ok: boolean; retryAfterSec?: number }> {
  const store = getDeviceStore();
  const rateKey = `admin_login_ip:${ip}`;
  const max = getRegistrationMaxAttempts();
  const lockMin = getRegistrationLockMinutes();
  const now = new Date();
  const existing = await store.getRate(rateKey);
  if (existing?.locked_until) {
    const until = new Date(existing.locked_until).getTime();
    if (until > now.getTime()) {
      return { ok: false, retryAfterSec: Math.ceil((until - now.getTime()) / 1000) };
    }
  }
  let attemptCount = 1;
  let windowStarted = now;
  if (existing) {
    const started = new Date(existing.window_started_at);
    if (now.getTime() - started.getTime() < 15 * 60_000) {
      attemptCount = existing.attempt_count + 1;
      windowStarted = started;
    }
  }
  const lockedUntil =
    attemptCount >= max ? new Date(now.getTime() + lockMin * 60_000) : null;
  await store.upsertRate({
    rate_key: rateKey,
    attempt_count: attemptCount,
    window_started_at: windowStarted.toISOString(),
    locked_until: lockedUntil ? lockedUntil.toISOString() : null,
  });
  if (lockedUntil) {
    return {
      ok: false,
      retryAfterSec: Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000),
    };
  }
  return { ok: true };
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  let body: { email?: string; password?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const email = (body.email ?? "").trim();
  const password = body.password ?? "";
  if (!email || !password) {
    return NextResponse.json(
      { error: "IDまたはパスワードが正しくありません。" },
      { status: 401 }
    );
  }

  const ip = clientIp(request);
  const store = getDeviceStore();
  const existing = await store.getRate(`admin_login_ip:${ip}`);
  if (existing?.locked_until) {
    const until = new Date(existing.locked_until).getTime();
    if (until > Date.now()) {
      return NextResponse.json(
        {
          error: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
          retryAfterSec: Math.ceil((until - Date.now()) / 1000),
        },
        { status: 429 }
      );
    }
  }

  // 開発専用管理者（本番では絶対に有効にならない）
  if (isDeviceAuthDevStoreEnabled() && isDevAdminCredentials(email, password)) {
    await store.upsertRate({
      rate_key: `admin_login_ip:${ip}`,
      attempt_count: 0,
      window_started_at: new Date().toISOString(),
      locked_until: null,
    });
    const response = NextResponse.json(
      { ok: true, mode: "dev" },
      { headers: { "Cache-Control": "no-store" } }
    );
    response.cookies.set(ADMIN_DEV_COOKIE, createDevAdminCookieValue(DEV_ADMIN_USER_ID), {
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      path: "/",
      maxAge: 120 * 60,
    });
    return response;
  }

  if (!isSupabaseConfigured()) {
    await bumpFail(ip);
    return NextResponse.json(
      { error: "認証の設定が完了していません。" },
      { status: 503 }
    );
  }

  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error || !data.user) {
      const fail = await bumpFail(ip);
      if (!fail.ok) {
        return NextResponse.json(
          {
            error: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
            retryAfterSec: fail.retryAfterSec,
          },
          { status: 429 }
        );
      }
      return NextResponse.json(
        { error: "IDまたはパスワードが正しくありません。" },
        { status: 401 }
      );
    }

    const { data: isAdmin, error: adminError } = await supabase.rpc("is_app_admin");
    if (adminError || isAdmin !== true) {
      await supabase.auth.signOut({ scope: "local" });
      const fail = await bumpFail(ip);
      if (!fail.ok) {
        return NextResponse.json(
          {
            error: "試行回数が上限に達しました。しばらくしてから再度お試しください。",
            retryAfterSec: fail.retryAfterSec,
          },
          { status: 429 }
        );
      }
      return NextResponse.json(
        { error: "管理者権限がありません。" },
        { status: 403 }
      );
    }

    await store.upsertRate({
      rate_key: `admin_login_ip:${ip}`,
      attempt_count: 0,
      window_started_at: new Date().toISOString(),
      locked_until: null,
    });

    return NextResponse.json(
      { ok: true, mode: "supabase" },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    await bumpFail(ip);
    return NextResponse.json(
      { error: "ログインに失敗しました。" },
      { status: 500 }
    );
  }
}
