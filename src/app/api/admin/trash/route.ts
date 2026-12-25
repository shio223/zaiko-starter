import { requireAdmin } from "@/lib/device-auth/api-guard";
import { bffDbError, bffJson } from "@/lib/bff/guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { listCalendarTrash } from "@/lib/schedule/calendar-trash";

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return bffJson({ error: "サーバー設定が完了していません。" }, 503);
  }
  const url = new URL(request.url);
  try {
    const result = await listCalendarTrash(createSupabaseAdmin(), {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
      kind: url.searchParams.get("kind"),
      operatorName: url.searchParams.get("operatorName"),
      keyword: url.searchParams.get("keyword"),
      page: Number(url.searchParams.get("page") ?? "1"),
      pageSize: Number(url.searchParams.get("pageSize") ?? "50"),
    });
    return bffJson(result);
  } catch (error) {
    return bffDbError({
      message: error instanceof Error ? error.message : "ゴミ箱を取得できませんでした。",
    });
  }
}
