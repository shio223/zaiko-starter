import { bffGuard, bffJson } from "@/lib/bff/guard";
import { backfillServiceRecords, processServiceRecordSyncJobs } from "@/lib/service-records/sync";
import { readJsonBody } from "@/lib/bff/guard";
import { auditWrite } from "@/lib/operation-log/hooks";

/** 編集できる端末だけが、失敗した同期を再実行する。GET では呼ばない。 */
export async function POST(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  try {
    const body = await readJsonBody<{ backfill?: boolean }>(request);
    if (body?.backfill) {
      const processed = await backfillServiceRecords(guard.supabase, { request, trigger: "manual" });
      if (processed > 0) {
        await auditWrite(request, {
          feature: "service_records",
          action: "sync",
          targetName: "サービス実績の一括同期",
          summary: `手動再実行（一括）: ${processed}件処理`,
          after: { processed, backfill: true },
        });
      }
      return bffJson({ processed, failed: 0, missing: false, backfill: true });
    }
    const result = await processServiceRecordSyncJobs(guard.supabase, 40, {
      request,
      trigger: "manual",
    });
    if (result.missing) {
      return bffJson({ error: "サービス実績の準備がまだできていません。", missing: true }, 503);
    }
    if (result.processed > 0) {
      await auditWrite(request, {
        feature: "service_records",
        action: "sync",
        targetName: "サービス実績の同期",
        summary: `手動再実行: ${result.processed}件処理`,
        after: result,
      });
    }
    return bffJson(result);
  } catch (error) {
    return bffJson(
      { error: error instanceof Error ? error.message : "同期できませんでした。" },
      400
    );
  }
}
