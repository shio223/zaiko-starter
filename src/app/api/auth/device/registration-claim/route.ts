import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
  getRegistrationLockMinutes,
  getRegistrationMaxAttempts,
} from "@/lib/device-auth/config";
import { resolveRegistrationClaim } from "@/lib/device-auth/service";
import { getDeviceStore } from "@/lib/device-auth/store";

/**
 * QR ランディング用。claimId（登録コード UUID）からプリフィル情報を返す。
 * 平文コードは URL に含めず、この POST レスポンスでのみ返す。
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }
  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "認証の設定が完了していません。" }, { status: 503 });
  }

  let body: { claimId?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const claimId = (body.claimId ?? "").trim();
  if (!claimId) {
    return NextResponse.json({ error: "請求が無効です。" }, { status: 400 });
  }

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  const store = getDeviceStore();
  const rateKey = `reg_claim_ip:${ip}`;
  const existing = await store.getRate(rateKey);
  const now = new Date();
  if (existing?.locked_until && new Date(existing.locked_until).getTime() > now.getTime()) {
    return NextResponse.json(
      { error: "しばらくしてから再度お試しください。" },
      { status: 429 }
    );
  }

  const claim = await resolveRegistrationClaim(claimId);
  if (!claim) {
    // 失敗もカウント（列挙対策）
    const max = getRegistrationMaxAttempts();
    const lockMin = getRegistrationLockMinutes();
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
    return NextResponse.json({ error: "登録情報を取得できません。" }, { status: 404 });
  }

  return NextResponse.json(
    {
      ownershipType: claim.ownershipType,
      externalLineNumber: claim.externalLineNumber,
      deviceLabel: claim.deviceLabel,
      deviceType: claim.deviceType,
      registrationCode: claim.registrationCode,
      expiresAt: claim.expiresAt,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
