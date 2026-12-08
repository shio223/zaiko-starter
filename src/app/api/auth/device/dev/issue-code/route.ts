/**
 * 開発専用だった都度コード発行。共通コード運用のため廃止（410）。
 * 本番ビルドでは 404。
 */
import { NextResponse } from "next/server";
import { isDeviceAuthDevStoreEnabled } from "@/lib/device-auth/config";

export async function POST() {
  if (process.env.NODE_ENV !== "development" || !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  return NextResponse.json(
    {
      error:
        "都度の登録コード発行は廃止されました。DEVICE_REGISTRATION_SHARED_CODE を使って登録してください。",
      deprecated: true,
    },
    { status: 410 }
  );
}
