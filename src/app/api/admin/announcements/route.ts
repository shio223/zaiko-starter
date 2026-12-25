import { NextResponse } from "next/server";
import {
  createAnnouncement,
  listAnnouncementsForAdmin,
} from "@/lib/announcements/service";
import { requireAdmin } from "@/lib/device-auth/api-guard";
import { auditWrite } from "@/lib/operation-log/hooks";

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;

  try {
    const items = await listAnnouncementsForAdmin();
    return NextResponse.json(
      {
        announcements: items.map((item) => ({
          id: item.announcement.id,
          title: item.announcement.title,
          body: item.announcement.body,
          targetMode: item.announcement.target_mode,
          expiresAt: item.announcement.expires_at,
          status: item.announcement.status,
          stoppedAt: item.announcement.stopped_at,
          createdAt: item.announcement.created_at,
          targetCount: item.targetCount,
          ackedCount: item.ackedCount,
          unackedCount: item.unackedCount,
        })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { error: "配信履歴を取得できませんでした。" },
      { status: 503 }
    );
  }
}

type Body = {
  title?: string;
  body?: string;
  expiresAt?: string | null;
  targetAll?: boolean;
  personKeys?: string[];
  deviceIds?: string[];
};

export async function POST(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (auth.auth.kind !== "admin") {
    return NextResponse.json({ error: "管理者権限が必要です。" }, { status: 403 });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  try {
    const row = await createAnnouncement({
      title: body.title ?? "",
      body: body.body ?? "",
      expiresAt: body.expiresAt,
      targetAll: Boolean(body.targetAll),
      personKeys: Array.isArray(body.personKeys) ? body.personKeys : [],
      deviceIds: Array.isArray(body.deviceIds) ? body.deviceIds : [],
      createdBy: auth.auth.userId,
    });
    await auditWrite(request, {
      source: "admin",
      feature: "announcements",
      action: "create",
      targetId: row.id,
      targetName: row.title,
      before: null,
      after: {
        id: row.id,
        title: row.title,
        target_mode: row.target_mode,
        expires_at: row.expires_at,
        status: row.status,
        body_length: (row.body ?? "").length,
      },
    });
    return NextResponse.json(
      { ok: true, id: row.id },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : "配信に失敗しました。";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
