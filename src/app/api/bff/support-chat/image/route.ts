import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { requireUnlockedDevice, resolveScheduleDisplayDevice } from "@/lib/device-auth/api-guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";

function json(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

async function canRead(request: Request): Promise<NextResponse | null> {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  return null;
}

export async function GET(request: Request) {
  const denied = await canRead(request);
  if (denied) return denied;
  if (!isSupabaseAdminConfigured()) return json(503, "サーバー設定が完了していません。");
  const path = new URL(request.url).searchParams.get("path") ?? "";
  if (!/^[0-9a-f-]{36}\.jpg$/i.test(path)) return json(400, "画像を確認してください。");
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase.storage.from("support-chat").download(path);
  if (error || !data) return json(404, "画像を表示できません。");
  const bytes = await data.arrayBuffer();
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  const display = await resolveScheduleDisplayDevice(request);
  if (display) return json(403, "閲覧専用端末は投稿できません。");
  const unlocked = await requireUnlockedDevice(request);
  if (!unlocked.ok) return unlocked.response;
  if (!isSupabaseAdminConfigured()) return json(503, "サーバー設定が完了していません。");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json(400, "画像を確認してください。");
  }
  const file = form.get("file");
  if (!(file instanceof Blob) || file.size < 1 || file.size > 1_500_000) {
    return json(400, "画像を確認してください。");
  }
  const path = `${crypto.randomUUID()}.jpg`;
  const supabase = createSupabaseAdmin();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { error } = await supabase.storage.from("support-chat").upload(path, bytes, {
    contentType: "image/jpeg",
    upsert: false,
  });
  if (error) return json(503, "画像を保存できません。チャット用の保存先が未準備の可能性があります。");
  await auditWrite(request, {
    feature: "support_chat",
    action: "create",
    targetId: path,
    targetName: path,
    after: { path, size: file.size },
    summary: "チャット画像を保存",
  });
  return NextResponse.json({ path }, { headers: { "Cache-Control": "no-store" } });
}
