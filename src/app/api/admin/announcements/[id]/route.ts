import { NextResponse } from "next/server";
import {
  getAnnouncementDetailForAdmin,
  stopAnnouncement,
} from "@/lib/announcements/service";
import { requireAdmin } from "@/lib/device-auth/api-guard";
import { auditWrite } from "@/lib/operation-log/hooks";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;

  try {
    const detail = await getAnnouncementDetailForAdmin(id);
    if (!detail) {
      return NextResponse.json({ error: "見つかりません。" }, { status: 404 });
    }
    return NextResponse.json(
      {
        id: detail.announcement.id,
        title: detail.announcement.title,
        body: detail.announcement.body,
        targetMode: detail.announcement.target_mode,
        expiresAt: detail.announcement.expires_at,
        status: detail.announcement.status,
        stoppedAt: detail.announcement.stopped_at,
        createdAt: detail.announcement.created_at,
        targetCount: detail.targetCount,
        ackedCount: detail.ackedCount,
        unackedCount: detail.unackedCount,
        recipients: detail.recipients.map((r) => ({
          kind: r.kind,
          key: r.key,
          label: r.label,
          acked: r.acked,
          ackedAt: r.ackedAt,
          ackedByDeviceId: r.ackedByDeviceId,
          displayName: r.displayName,
        })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json({ error: "取得に失敗しました。" }, { status: 503 });
  }
}

export async function PATCH(request: Request, ctx: Ctx) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;

  let body: { stop?: boolean };
  try {
    body = (await request.json()) as { stop?: boolean };
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.stop) {
    return NextResponse.json({ error: "操作を指定してください。" }, { status: 400 });
  }

  try {
    const row = await stopAnnouncement(id);
    if (!row) {
      return NextResponse.json(
        { error: "配信中のお知らせが見つかりません。" },
        { status: 404 }
      );
    }
    await auditWrite(request, {
      source: "admin",
      feature: "announcements",
      action: "update",
      targetId: row.id,
      targetName: row.title,
      before: { status: "active" },
      after: { status: row.status, stopped_at: row.stopped_at, title: row.title },
      summary: "お知らせ配信を停止",
    });
    return NextResponse.json(
      { ok: true, status: row.status, stoppedAt: row.stopped_at },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json({ error: "配信停止に失敗しました。" }, { status: 503 });
  }
}
