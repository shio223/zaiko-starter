import { requireAdmin } from "@/lib/device-auth/api-guard";
import { bffDbError, bffJson, isUuid } from "@/lib/bff/guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { retryPendingOperationLogs } from "@/lib/operation-log/record";
import {
  listOperationLogDetails,
  listOperationLogFailures,
  listOperationLogs,
  listUncertainBusinessRequests,
} from "@/lib/operation-log/query";

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return bffJson({ error: "サーバー設定が完了していません。" }, 503);
  }

  const url = new URL(request.url);
  const detailId = url.searchParams.get("id");
  const supabase = createSupabaseAdmin();

  try {
    if (url.searchParams.get("failures") === "1") {
      await retryPendingOperationLogs(20);
      const failures = await listOperationLogFailures(supabase);
      const uncertain = await listUncertainBusinessRequests(supabase);
      return bffJson({ failures, pending: failures.length, uncertain });
    }

    if (detailId) {
      if (!isUuid(detailId)) return bffJson({ error: "履歴が指定されていません。" }, 400);
      const details = await listOperationLogDetails(
        supabase,
        detailId,
        Number(url.searchParams.get("page") ?? "1"),
        Number(url.searchParams.get("pageSize") ?? "50")
      );
      return bffJson(details);
    }

    await retryPendingOperationLogs(5);
    const result = await listOperationLogs(supabase, {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
      deviceName: url.searchParams.get("deviceName"),
      operatorName: url.searchParams.get("operatorName"),
      feature: url.searchParams.get("feature"),
      action: url.searchParams.get("action"),
      keyword: url.searchParams.get("keyword"),
      page: Number(url.searchParams.get("page") ?? "1"),
      pageSize: Number(url.searchParams.get("pageSize") ?? "50"),
    });
    const failures = await listOperationLogFailures(supabase);
    const uncertain = await listUncertainBusinessRequests(supabase);
    return bffJson({
      ...result,
      pendingFailures: failures.length,
      uncertainRequests: uncertain.length,
    });
  } catch (error) {
    return bffDbError({
      message: error instanceof Error ? error.message : "操作履歴を取得できませんでした。",
    });
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return bffJson({ error: "サーバー設定が完了していません。" }, 503);
  }
  try {
    const result = await retryPendingOperationLogs(50);
    const failures = await listOperationLogFailures(createSupabaseAdmin());
    return bffJson({ ...result, pending: failures.length, failures });
  } catch (error) {
    return bffDbError({
      message: error instanceof Error ? error.message : "操作履歴を再保存できませんでした。",
    });
  }
}
