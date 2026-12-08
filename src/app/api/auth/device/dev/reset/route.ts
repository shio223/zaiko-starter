/**
 * 開発専用: メモリ店舗の端末・レート制限・監査をリセット。
 * 本番ビルドでは常に 404。
 */
import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import { isDeviceAuthDevStoreEnabled } from "@/lib/device-auth/config";
import { resetDevDeviceStore } from "@/lib/device-auth/store";

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development" || !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }
  resetDevDeviceStore();
  return NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } }
  );
}
