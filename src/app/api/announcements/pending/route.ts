import { NextResponse } from "next/server";
import { resolveAnnouncementDevice } from "@/lib/announcements/device-auth";
import { listPendingAnnouncementsForDevice } from "@/lib/announcements/service";

/**
 * 自分宛ての未確認お知らせのみ返す。
 * 未認証には空配列（端末・社員一覧は出さない）。
 */
export async function GET(request: Request) {
  const device = await resolveAnnouncementDevice(request);
  if (!device) {
    return NextResponse.json(
      { announcements: [] },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const announcements = await listPendingAnnouncementsForDevice(device);
    return NextResponse.json(
      { announcements },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { error: "お知らせを取得できませんでした。" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
