import { NextResponse } from "next/server";
import { resolveAnnouncementDevice } from "@/lib/announcements/device-auth";
import { acknowledgeAnnouncement } from "@/lib/announcements/service";
import { isSameOriginRequest } from "@/lib/auth/api-auth";
import { auditWrite } from "@/lib/operation-log/hooks";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";

type Body = { announcementId?: string };

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "不正なリクエストです。" }, { status: 403 });
  }

  const device = await resolveAnnouncementDevice(request);
  if (!device) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const announcementId = (body.announcementId ?? "").trim();
  if (!announcementId) {
    return NextResponse.json({ error: "お知らせを指定してください。" }, { status: 400 });
  }

  try {
    let alreadyAcked = false;
    if (isSupabaseAdminConfigured()) {
      const existing = await createSupabaseAdmin()
        .from("app_announcement_acks")
        .select("announcement_id")
        .eq("announcement_id", announcementId)
        .eq("acked_by_device_id", device.id)
        .limit(1);
      alreadyAcked = (existing.data ?? []).length > 0;
    }
    const result = await acknowledgeAnnouncement({ announcementId, device });
    if (!result.ok) {
      const status =
        result.code === "not_found"
          ? 404
          : result.code === "not_targeted"
            ? 403
            : 409;
      return NextResponse.json(
        { error: result.message },
        { status, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!alreadyAcked) {
      await auditWrite(request, {
        feature: "announcements",
        action: "other",
        targetId: announcementId,
        targetName: "お知らせ確認",
        after: { announcementId, acked: true },
        summary: "お知らせを確認",
      });
    }
    return NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { error: "確認の保存に失敗しました。" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
