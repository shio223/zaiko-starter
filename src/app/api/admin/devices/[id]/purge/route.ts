import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import { purgeRevokedDevice } from "@/lib/device-auth/service";

type RouteContext = { params: Promise<{ id: string }> };

/** 登録解除済み端末の完全削除。有効端末は拒否する。管理者のみ。 */
export async function POST(request: Request, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (auth.auth.kind !== "admin") {
    return NextResponse.json({ error: "管理者権限が必要です。" }, { status: 403 });
  }
  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "認証の設定が完了していません。" }, { status: 503 });
  }

  const { id } = await context.params;
  const result = await purgeRevokedDevice({
    deviceId: id,
    actorUserId: auth.auth.userId,
  });

  if (result === "not_found") {
    return NextResponse.json({ error: "端末が見つかりません。" }, { status: 404 });
  }
  if (result === "still_active") {
    return NextResponse.json(
      { error: "有効な端末は完全削除できません。先に登録解除してください。" },
      { status: 409 }
    );
  }
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
