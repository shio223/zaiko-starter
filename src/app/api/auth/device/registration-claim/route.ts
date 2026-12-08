import { NextResponse } from "next/server";

/**
 * 旧 QR クレーム API。廃止済み。
 */
export async function POST() {
  return NextResponse.json(
    {
      error: "登録用 QR は廃止されました。通常の登録画面から共通コードで登録してください。",
      deprecated: true,
    },
    { status: 410 }
  );
}
