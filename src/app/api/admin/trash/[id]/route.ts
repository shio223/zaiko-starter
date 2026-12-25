import { requireAdmin } from "@/lib/device-auth/api-guard";
import { bffDbError, bffJson, isUuid } from "@/lib/bff/guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { previewCalendarRestore } from "@/lib/schedule/calendar-trash";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return bffJson({ error: "サーバー設定が完了していません。" }, 503);
  }
  const { id } = await context.params;
  if (!isUuid(id)) return bffJson({ error: "削除履歴が指定されていません。" }, 400);
  try {
    const preview = await previewCalendarRestore(createSupabaseAdmin(), id);
    return bffJson(preview);
  } catch (error) {
    return bffDbError({
      message: error instanceof Error ? error.message : "復元内容を確認できませんでした。",
    });
  }
}
