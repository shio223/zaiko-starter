import { NextResponse } from "next/server";
import { listAnnouncementTargetsForAdmin } from "@/lib/announcements/service";
import { requireAdmin } from "@/lib/device-auth/api-guard";

/** 管理者のみ。未認証には社員・端末一覧を返さない。 */
export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;

  try {
    const data = await listAnnouncementTargetsForAdmin();
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { error: "配信先一覧を取得できませんでした。" },
      { status: 503 }
    );
  }
}
