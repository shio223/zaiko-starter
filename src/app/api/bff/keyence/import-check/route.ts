import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { publicHandheldMessage } from "@/lib/keyence/handheld-line";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import {
  HANDHELD_IMPORT_LOG_LINES_TABLE,
  HANDHELD_IMPORT_LOGS_TABLE,
} from "@/lib/supabase/handheld-import-schema";

/** KEYENCE ファイルの取込状態（読取のみ）。失敗行があるときは再処理できる。 */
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
  const empty = { alreadyImported: false, retryable: false, failures: [] };
  if (!hash) {
    return NextResponse.json(empty, { headers: { "Cache-Control": "no-store" } });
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
      return NextResponse.json(empty, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const logId = data?.[0]?.id as string | undefined;
  if (!logId) {
    return NextResponse.json(empty, { headers: { "Cache-Control": "no-store" } });
  }

  const { data: failedLines, error: lineError } = await supabase
    .from(HANDHELD_IMPORT_LOG_LINES_TABLE)
    .select("line_number,part_number,result_message")
    .eq("import_log_id", logId)
    .eq("result", "failed")
    .order("line_number", { ascending: true });
  if (lineError) {
    return NextResponse.json({ error: lineError.message }, { status: 500 });
  }

  const failures = (failedLines ?? []).map((row) => ({
    lineNumber: Number(row.line_number ?? 0),
    partNumber: String(row.part_number ?? ""),
    message: publicHandheldMessage(String(row.result_message ?? "")),
  }));

  return NextResponse.json(
    {
      alreadyImported: failures.length === 0,
      retryable: failures.length > 0,
      failures,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
