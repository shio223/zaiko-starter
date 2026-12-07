/**
 * 開発専用: DEVICE_AUTH_DEV_STORE=1 のときだけ登録コードを発行できる。
 * 本番ビルドでは常に 404。一般利用者向けの迂回経路にしない。
 */
import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import { isDeviceAuthDevStoreEnabled } from "@/lib/device-auth/config";
import { issueRegistrationCode } from "@/lib/device-auth/service";
import type { OwnershipType } from "@/lib/device-auth/types";

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development" || !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  let body: {
    ownershipType?: string;
    externalLineNumber?: string;
    deviceLabel?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const ownershipType = body.ownershipType as OwnershipType;
  if (ownershipType !== "personal" && ownershipType !== "shared") {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const issued = await issueRegistrationCode({
    ownershipType,
    externalLineNumber: body.externalLineNumber,
    deviceLabel: body.deviceLabel,
    createdBy: "00000000-0000-4000-8000-000000000001",
  });

  return NextResponse.json(
    { code: issued.code, expiresAt: issued.expiresAt, id: issued.id },
    { headers: { "Cache-Control": "no-store" } }
  );
}
