import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";

/**
 * QR 発行は廃止（共通コード運用）。互換のため 410 を返す。
 */
export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  return NextResponse.json(
    {
      error: "登録用 QR の発行は廃止されました。",
      deprecated: true,
    },
    { status: 410 }
  );
}
