import { bffGuard, bffJson } from "@/lib/bff/guard";
import { backfillServiceRecords, processServiceRecordSyncJobs } from "@/lib/service-records/sync";
import { readJsonBody } from "@/lib/bff/guard";

/** 編集できる端末だけが、失敗した同期を再実行する。GET では呼ばない。 */
export async function POST(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  try {
    const body = await readJsonBody<{ backfill?: boolean }>(request);
    if (body?.backfill) {
      const processed = await backfillServiceRecords(guard.supabase);
      return bffJson({ processed, failed: 0, missing: false, backfill: true });
    }
    const result = await processServiceRecordSyncJobs(guard.supabase);
    if (result.missing) {
      return bffJson({ error: "サービス実績の準備がまだできていません。", missing: true }, 503);
    }
    return bffJson(result);
  } catch (error) {
    return bffJson(
      { error: error instanceof Error ? error.message : "同期できませんでした。" },
      400
    );
  }
}
