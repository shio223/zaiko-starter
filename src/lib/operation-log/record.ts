import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingDbObject } from "@/lib/bff/guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import {
  correlationIdFor,
  readIdempotencyKey,
  resolveOperationActor,
  scopedIdempotencyKey,
  systemActor,
} from "@/lib/operation-log/actor";
import { sanitizeAuditValue, valuesEqual } from "@/lib/operation-log/sanitize";
import type { OperationLogInput } from "@/lib/operation-log/types";

const DETAIL_CHUNK = 200;

type InsertPayload = {
  p_device_id: string | null;
  p_device_name: string;
  p_extension_number: string | null;
  p_operator_name: string | null;
  p_operator_identified: boolean;
  p_ownership_type: string | null;
  p_source: string;
  p_feature: string;
  p_action: string;
  p_target_id: string | null;
  p_target_name: string;
  p_before_data: unknown;
  p_after_data: unknown;
  p_correlation_id: string;
  p_idempotency_key: string | null;
  p_actor_user_id: string | null;
  p_summary: string;
  p_details: Array<Record<string, unknown>>;
};

export async function snapshotRow(
  supabase: SupabaseClient,
  table: string,
  id: string,
  select = "*"
): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase.from(table).select(select).eq("id", id).maybeSingle();
  if (error || !data) return null;
  return data as unknown as Record<string, unknown>;
}

export function targetNameFrom(
  row: Record<string, unknown> | null | undefined,
  keys: string[]
): string {
  if (!row) return "";
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

async function insertPayload(payload: InsertPayload): Promise<string | null> {
  const supabase = createSupabaseAdmin();
  const first = payload.p_details.slice(0, DETAIL_CHUNK);
  const rest = payload.p_details.slice(DETAIL_CHUNK);
  let { data, error } = await supabase.rpc("insert_operation_log", {
    ...payload,
    p_details: first,
    p_detail_count: payload.p_details.length,
  });
  if (error && /p_detail_count|Could not find the function/i.test(error.message)) {
    const fallback = await supabase.rpc("insert_operation_log", {
      ...payload,
      p_details: first,
    });
    data = fallback.data;
    error = fallback.error;
  }
  if (error) {
    throw new Error(error.message);
  }
  const logId = typeof data === "string" ? data : null;
  if (!logId) return null;
  for (let i = 0; i < rest.length; i += DETAIL_CHUNK) {
    const chunk = rest.slice(i, i + DETAIL_CHUNK);
    const appended = await supabase.rpc("append_operation_log_details", {
      p_log_id: logId,
      p_details: chunk,
      p_start_line: DETAIL_CHUNK + i,
    });
    if (appended.error) {
      throw new Error(appended.error.message);
    }
  }
  return logId;
}

async function persistFailure(payload: InsertPayload, message: string): Promise<void> {
  try {
    const supabase = createSupabaseAdmin();
    const row = {
      error_message: message.slice(0, 1000),
      idempotency_key: payload.p_idempotency_key,
      payload,
      last_attempt_at: new Date().toISOString(),
    };
    if (payload.p_idempotency_key) {
      const existing = await supabase
        .from("operation_log_failures")
        .select("id,attempt_count")
        .eq("idempotency_key", payload.p_idempotency_key)
        .eq("status", "pending")
        .maybeSingle();
      if (existing.data?.id) {
        await supabase
          .from("operation_log_failures")
          .update({
            attempt_count: Number(existing.data.attempt_count ?? 1) + 1,
            last_attempt_at: row.last_attempt_at,
            error_message: row.error_message,
            payload,
          })
          .eq("id", existing.data.id);
        return;
      }
    }
    await supabase.from("operation_log_failures").insert(row);
  } catch (error) {
    console.error("operation log failure persist", error);
  }
}

export async function retryPendingOperationLogs(limit = 10): Promise<{ retried: number; resolved: number }> {
  if (!isSupabaseAdminConfigured()) return { retried: 0, resolved: 0 };
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("operation_log_failures")
    .select("id,payload,attempt_count")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error || !data) return { retried: 0, resolved: 0 };

  let resolved = 0;
  for (const row of data as Array<{ id: string; payload: InsertPayload; attempt_count: number }>) {
    try {
      const logId = await insertPayload(row.payload);
      if (!logId) throw new Error("操作履歴を再保存できませんでした。");
      await supabase
        .from("operation_log_failures")
        .update({
          status: "resolved",
          resolved_log_id: logId,
          last_attempt_at: new Date().toISOString(),
          attempt_count: Number(row.attempt_count ?? 1) + 1,
        })
        .eq("id", row.id);
      resolved += 1;
    } catch (retryError) {
      await supabase
        .from("operation_log_failures")
        .update({
          attempt_count: Number(row.attempt_count ?? 1) + 1,
          last_attempt_at: new Date().toISOString(),
          error_message: retryError instanceof Error ? retryError.message.slice(0, 1000) : "再試行に失敗しました。",
        })
        .eq("id", row.id);
    }
  }
  return { retried: data.length, resolved };
}

export async function recordOperation(input: OperationLogInput): Promise<string | null> {
  if (!isSupabaseAdminConfigured()) return null;
  if (input.before !== undefined && input.after !== undefined && valuesEqual(input.before, input.after)) {
    return null;
  }

  const actor =
    input.actor ??
    (input.request ? await resolveOperationActor(input.request, input.source) : systemActor(input.source));
  const source = input.source ?? actor.source;
  const correlationId = input.correlationId ?? correlationIdFor(input.request);
  const idempotencyKey = scopedIdempotencyKey(
    actor,
    input.idempotencyKey ?? readIdempotencyKey(input.request)
  );

  const details = (input.details ?? []).map((detail) => ({
    target_id: detail.targetId ?? null,
    target_name: detail.targetName ?? "",
    action: detail.action ?? input.action,
    before_data: sanitizeAuditValue(detail.before ?? null),
    after_data: sanitizeAuditValue(detail.after ?? null),
  }));

  const payload: InsertPayload = {
    p_device_id: actor.deviceId,
    p_device_name: actor.deviceName,
    p_extension_number: actor.extensionNumber,
    p_operator_name: actor.operatorName,
    p_operator_identified: actor.operatorIdentified,
    p_ownership_type: actor.ownershipType,
    p_source: source,
    p_feature: input.feature,
    p_action: input.action,
    p_target_id: input.targetId ?? null,
    p_target_name: input.targetName ?? "",
    p_before_data: sanitizeAuditValue(input.before ?? null),
    p_after_data: sanitizeAuditValue(input.after ?? null),
    p_correlation_id: correlationId,
    p_idempotency_key: idempotencyKey,
    p_actor_user_id: actor.actorUserId,
    p_summary: input.summary ?? "",
    p_details: details,
  };

  try {
    const logId = await insertPayload(payload);
    void retryPendingOperationLogs(5);
    return logId;
  } catch (error) {
    const message = error instanceof Error ? error.message : "操作履歴を保存できませんでした。";
    if (isMissingDbObject({ message })) {
      console.error("operation log insert", message);
      return null;
    }
    console.error("operation log insert", message);
    await persistFailure(payload, message);
    return null;
  }
}

export async function recordAutoSync(input: Omit<OperationLogInput, "source">): Promise<string | null> {
  const actor = input.actor
    ? { ...input.actor, source: "auto_sync" as const }
    : input.request
      ? { ...(await resolveOperationActor(input.request)), source: "auto_sync" as const }
      : systemActor("auto_sync");
  return recordOperation({
    ...input,
    actor,
    source: "auto_sync",
    action: input.action ?? "sync",
    correlationId: input.correlationId ?? correlationIdFor(input.request),
    idempotencyKey:
      input.idempotencyKey ?? readIdempotencyKey(input.request, "auto_sync"),
  });
}
