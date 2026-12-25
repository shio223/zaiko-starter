import { requireAdmin } from "@/lib/device-auth/api-guard";
import { bffDbError, bffJson, isUuid } from "@/lib/bff/guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { previewCalendarRestore } from "@/lib/schedule/calendar-trash";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { syncServiceRecordsAfterScheduleChange } from "@/lib/service-records/sync";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessIdempotency(request, "admin/trash/restore", () => restoreTrash(request, context));
}

async function restoreTrash(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return bffJson({ error: "サーバー設定が完了していません。" }, 503);
  }
  const { id } = await context.params;
  if (!isUuid(id)) return bffJson({ error: "削除履歴が指定されていません。" }, 400);

  const supabase = createSupabaseAdmin();
  try {
    const preview = await previewCalendarRestore(supabase, id);
    if (preview.conflict) {
      return bffJson({ error: preview.conflict, conflict: true }, 409);
    }
    const restored = await supabase.rpc("restore_calendar_deletion", { p_id: id });
    if (restored.error) {
      return bffJson({ error: restored.error.message, conflict: true }, 409);
    }

    const related = preview.row.related_ids ?? {};
    const scheduleIds = Array.isArray(related.schedule_ids)
      ? related.schedule_ids.filter((item): item is string => typeof item === "string")
      : preview.row.target_kind === "unit" && typeof related.schedule_id === "string"
        ? [related.schedule_id]
        : preview.row.target_kind === "schedule" ||
            preview.row.target_kind === "series" ||
            preview.row.target_kind === "series_day"
          ? [preview.row.target_id]
          : [];
    if (scheduleIds.length > 0) {
      // 一方向同期。手動削除済み実績と手動修正値は既存ルールで維持する。
      await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: scheduleIds, request });
    }

    await auditWrite(request, {
      feature: preview.row.target_kind === "held_work" ? "held_works" : "schedule_today",
      action: "restore",
      targetId: preview.row.target_id,
      targetName: preview.row.customer_name,
      before: preview.row,
      after: restored.data,
      summary: "ゴミ箱から復元",
    });
    return bffJson({ ok: true, restored: restored.data });
  } catch (error) {
    return bffDbError({
      message: error instanceof Error ? error.message : "復元できませんでした。",
    });
  }
}
