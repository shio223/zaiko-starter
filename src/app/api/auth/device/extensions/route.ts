/**
 * 内線マスタ一覧（登録画面の自動表示用）。秘密の登録コードは含めない。
 */
import { NextResponse } from "next/server";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import { listActiveExtensions } from "@/lib/device-auth/extension-directory";

export async function GET() {
  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json(
      { error: "認証の設定が完了していません。" },
      { status: 503 }
    );
  }

  const extensions = await listActiveExtensions();
  return NextResponse.json(
    {
      extensions: extensions.map((e) => ({
        extension: e.extension,
        displayName: e.kind === "free_name" ? null : e.displayName,
        kind: e.kind,
      })),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
