import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";

const GONE = {
  error:
    "都度の登録コード発行は廃止されました。共通の登録用認証コードで各端末から登録してください。",
  deprecated: true,
};

/**
 * 都度発行 API は廃止（共通コード運用）。互換のため 410 を返す。
 */
export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  return NextResponse.json(GONE, { status: 410 });
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  return NextResponse.json(GONE, { status: 410 });
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  return NextResponse.json(GONE, { status: 410 });
}
