import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import {
  issueRegistrationCode,
  rememberIssuedPlainCode,
  revokeRegistrationCode,
} from "@/lib/device-auth/service";
import { getDeviceStore } from "@/lib/device-auth/store";
import type { DeviceType, OwnershipType } from "@/lib/device-auth/types";

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;

  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "認証の設定が完了していません。" }, { status: 503 });
  }

  const codes = await getDeviceStore().listOpenCodes();
  return NextResponse.json(
    {
      codes: codes.map((c) => ({
        id: c.id,
        hint: c.code_hint,
        ownershipType: c.ownership_type,
        externalLineNumber: c.external_line_number,
        deviceLabel: c.device_label,
        deviceType: c.device_type,
        expiresAt: c.expires_at,
        createdAt: c.created_at,
      })),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (auth.auth.kind !== "admin") {
    return NextResponse.json({ error: "管理者権限が必要です。" }, { status: 403 });
  }

  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return NextResponse.json({ error: "認証の設定が完了していません。" }, { status: 503 });
  }

  let body: {
    ownershipType?: string;
    externalLineNumber?: string;
    deviceLabel?: string;
    deviceType?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const ownershipType = body.ownershipType as OwnershipType;
  if (ownershipType !== "personal" && ownershipType !== "shared") {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const deviceType = body.deviceType as DeviceType | undefined;
  if (
    deviceType &&
    deviceType !== "smartphone" &&
    deviceType !== "tablet" &&
    deviceType !== "pc" &&
    deviceType !== "other"
  ) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  try {
    const issued = await issueRegistrationCode({
      ownershipType,
      externalLineNumber: body.externalLineNumber,
      deviceLabel: body.deviceLabel,
      deviceType,
      createdBy: auth.auth.userId,
    });
    rememberIssuedPlainCode(issued.id, issued.code, issued.expiresAt);
    return NextResponse.json(
      {
        id: issued.id,
        code: issued.code,
        expiresAt: issued.expiresAt,
        hint: issued.hint,
        claimPath: `/r/${issued.id}`,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "external_line_required" || message === "device_label_required") {
      return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
    }
    return NextResponse.json({ error: "発行に失敗しました。" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (auth.auth.kind !== "admin") {
    return NextResponse.json({ error: "管理者権限が必要です。" }, { status: 403 });
  }

  const url = new URL(request.url);
  const codeId = url.searchParams.get("id");
  if (!codeId) {
    return NextResponse.json({ error: "id が必要です。" }, { status: 400 });
  }

  const ok = await revokeRegistrationCode({
    codeId,
    actorUserId: auth.auth.userId,
  });
  return NextResponse.json({ ok }, { headers: { "Cache-Control": "no-store" } });
}
