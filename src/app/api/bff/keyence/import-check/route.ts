import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { HANDHELD_IMPORT_LOGS_TABLE } from "@/lib/supabase/handheld-import-schema";

/** KEYENCE ファイル重複チェック（読取のみ） */
export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: { fileContentHash?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const hash = body.fileContentHash?.trim() ?? "";
  if (!hash) {
    return NextResponse.json({ alreadyImported: false }, { headers: { "Cache-Control": "no-store" } });
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from(HANDHELD_IMPORT_LOGS_TABLE)
    .select("id")
    .eq("file_content_hash", hash)
    .limit(1);

  if (error) {
    if (
      error.message.includes("does not exist") ||
      error.code === "42P01" ||
      error.code === "PGRST205"
    ) {
      return NextResponse.json(
        { alreadyImported: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    { alreadyImported: (data?.length ?? 0) > 0 },
    { headers: { "Cache-Control": "no-store" } }
  );
}
