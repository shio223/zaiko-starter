import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { requireAdmin } from "@/lib/device-auth/api-guard";

/**
 * 登録用 QR（claim URL のみ。平文コード・Auth 情報は含めない）
 */
export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const claimId = url.searchParams.get("claimId")?.trim() ?? "";
  if (!claimId) {
    return NextResponse.json({ error: "claimId が必要です。" }, { status: 400 });
  }

  const origin = url.origin;
  const target = `${origin}/r/${encodeURIComponent(claimId)}`;
  const png = await QRCode.toBuffer(target, {
    type: "png",
    width: 280,
    margin: 1,
    errorCorrectionLevel: "M",
  });

  return new NextResponse(new Uint8Array(png), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "no-store",
    },
  });
}
