import type { SupabaseClient } from "@supabase/supabase-js";
import { clampInt, escapeIlikePattern } from "@/lib/bff/guard";
import type { OperationLogDetailRow, OperationLogRow } from "@/lib/operation-log/types";

export type OperationLogQuery = {
  from?: string | null;
  to?: string | null;
  deviceName?: string | null;
  operatorName?: string | null;
  feature?: string | null;
  action?: string | null;
  keyword?: string | null;
  page?: number;
  pageSize?: number;
};

const SELECT =
  "id,occurred_at,device_id,device_name,extension_number,operator_name,operator_identified,ownership_type,source,feature,action,target_id,target_name,before_data,after_data,correlation_id,summary,detail_count";

export async function listOperationLogs(
  supabase: SupabaseClient,
  query: OperationLogQuery
): Promise<{ rows: OperationLogRow[]; total: number; page: number; pageSize: number }> {
  const pageSize = clampInt(String(query.pageSize ?? 50), 50, 1, 200);
  const page = clampInt(String(query.page ?? 1), 1, 1, 100000);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let builder = supabase.from("operation_logs").select(SELECT, { count: "exact" });
  if (query.from) builder = builder.gte("occurred_at", query.from);
  if (query.to) builder = builder.lte("occurred_at", query.to);
  if (query.deviceName?.trim()) {
    builder = builder.ilike("device_name", `%${escapeIlikePattern(query.deviceName.trim())}%`);
  }
  if (query.operatorName?.trim()) {
    builder = builder.ilike("operator_name", `%${escapeIlikePattern(query.operatorName.trim())}%`);
  }
  if (query.feature?.trim()) builder = builder.eq("feature", query.feature.trim());
  if (query.action?.trim()) builder = builder.eq("action", query.action.trim());
  if (query.keyword?.trim()) {
    const key = escapeIlikePattern(query.keyword.trim());
    builder = builder.or(
      `target_name.ilike.%${key}%,target_id.ilike.%${key}%,summary.ilike.%${key}%,device_name.ilike.%${key}%,operator_name.ilike.%${key}%`
    );
  }

  const { data, error, count } = await builder
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);
  if (error) throw new Error(error.message);
  return {
    rows: (data ?? []) as OperationLogRow[],
    total: count ?? 0,
    page,
    pageSize,
  };
}

export async function listOperationLogDetails(
  supabase: SupabaseClient,
  logId: string,
  page = 1,
  pageSize = 50
): Promise<{ details: OperationLogDetailRow[]; total: number; page: number; pageSize: number }> {
  const size = clampInt(String(pageSize), 50, 1, 200);
  const current = clampInt(String(page), 1, 1, 100000);
  const from = (current - 1) * size;
  const to = from + size - 1;
  const { data, error, count } = await supabase
    .from("operation_log_details")
    .select("id,operation_log_id,line_no,target_id,target_name,action,before_data,after_data", {
      count: "exact",
    })
    .eq("operation_log_id", logId)
    .order("line_no", { ascending: true })
    .range(from, to);
  if (error) throw new Error(error.message);
  return {
    details: (data ?? []) as OperationLogDetailRow[],
    total: count ?? 0,
    page: current,
    pageSize: size,
  };
}

export const OPERATION_LOG_EXPORT_LIMIT = 10000;

export async function listOperationLogsForExport(
  supabase: SupabaseClient,
  query: OperationLogQuery
): Promise<{ rows: OperationLogRow[]; total: number; truncated: boolean }> {
  const first = await listOperationLogs(supabase, { ...query, page: 1, pageSize: 200 });
  if (first.total > OPERATION_LOG_EXPORT_LIMIT) {
    return { rows: [], total: first.total, truncated: true };
  }
  const collected: OperationLogRow[] = [...first.rows];
  for (let page = 2; collected.length < first.total; page += 1) {
    const result = await listOperationLogs(supabase, { ...query, page, pageSize: 200 });
    collected.push(...result.rows);
    if (result.rows.length === 0) break;
  }
  return { rows: collected, total: first.total, truncated: false };
}

export async function listUncertainBusinessRequests(
  supabase: SupabaseClient
): Promise<
  Array<{
    id: string;
    actor_scope: string;
    idempotency_key: string;
    route: string;
    state: string;
    created_at: string;
    updated_at: string;
  }>
> {
  const { data, error } = await supabase
    .from("business_request_keys")
    .select("id,actor_scope,idempotency_key,route,state,created_at,updated_at")
    .in("state", ["pending", "uncertain"])
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205" || error.message.includes("does not exist")) {
      return [];
    }
    throw new Error(error.message);
  }
  return (data ?? []) as Array<{
    id: string;
    actor_scope: string;
    idempotency_key: string;
    route: string;
    state: string;
    created_at: string;
    updated_at: string;
  }>;
}

export async function listOperationLogFailures(
  supabase: SupabaseClient
): Promise<
  Array<{
    id: string;
    created_at: string;
    last_attempt_at: string;
    attempt_count: number;
    status: string;
    error_message: string;
    idempotency_key: string | null;
  }>
> {
  const { data, error } = await supabase
    .from("operation_log_failures")
    .select("id,created_at,last_attempt_at,attempt_count,status,error_message,idempotency_key")
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205" || error.message.includes("does not exist")) {
      return [];
    }
    throw new Error(error.message);
  }
  return (data ?? []) as Array<{
    id: string;
    created_at: string;
    last_attempt_at: string;
    attempt_count: number;
    status: string;
    error_message: string;
    idempotency_key: string | null;
  }>;
}
