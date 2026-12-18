import type { SupabaseClient } from "@supabase/supabase-js";
import { mapInventoryTransactionError } from "@/lib/api/inventory-transaction-errors";
import {
  HANDHELD_IMPORT_LOG_LINES_TABLE,
  HANDHELD_IMPORT_LOGS_TABLE,
} from "@/lib/supabase/handheld-import-schema";

export type HandheldLineInput = {
  fileHash: string;
  fileName: string;
  logKind: string;
  deviceId: string;
  rowCount: number;
  lineKey: string;
  lineNumber: number;
  scannedAt: string | null;
  lineDeviceId: string;
  mode: number | null;
  staffCode: string;
  shelfCode: string;
  partNumber: string;
  quantity: number | null;
  comment: string;
};

export type HandheldLineOutcome = {
  status: string;
  result: string;
  message: string;
  importLogId: string | null;
  transactionId: string | null;
};

type RpcPayload = {
  status?: string;
  result?: string;
  message?: string;
  importLogId?: string;
  transactionId?: string | null;
};

export class HandheldLineUnavailableError extends Error {
  constructor() {
    super("BT-600の再処理の準備ができていません。データベースの準備後に使えます。");
    this.name = "HandheldLineUnavailableError";
  }
}

const KNOWN_LINE_MESSAGES = [
  "未登録",
  "棚卸データは現在このシステムでは取込対象外です",
  "モードが不正です。",
  "品番が空です。",
  "数量が不正です。",
];

export function publicHandheldMessage(message: string): string {
  const trimmed = message.trim();
  if (!trimmed || trimmed === "OK") return trimmed;
  if (KNOWN_LINE_MESSAGES.some((item) => trimmed.startsWith(item))) return trimmed;
  return mapInventoryTransactionError(trimmed);
}

function isMissingFunction(error: { code?: string; message?: string }): boolean {
  const message = error.message ?? "";
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    message.includes("apply_handheld_stock_line") ||
    message.includes("Could not find the function")
  );
}

export async function applyHandheldStockLine(
  supabase: SupabaseClient,
  input: HandheldLineInput
): Promise<HandheldLineOutcome> {
  const { data, error } = await supabase.rpc("apply_handheld_stock_line", {
    p_file_hash: input.fileHash,
    p_file_name: input.fileName,
    p_log_kind: input.logKind,
    p_device_id: input.deviceId,
    p_row_count: input.rowCount,
    p_line_key: input.lineKey,
    p_line_number: input.lineNumber,
    p_scanned_at: input.scannedAt,
    p_line_device_id: input.lineDeviceId,
    p_mode: input.mode,
    p_staff_code: input.staffCode,
    p_shelf_code: input.shelfCode,
    p_part_number: input.partNumber,
    p_quantity: input.quantity,
    p_comment: input.comment,
  });

  if (error) {
    if (isMissingFunction(error)) throw new HandheldLineUnavailableError();
    throw new Error(error.message);
  }

  const payload = (data ?? {}) as RpcPayload;
  const message = payload.message ?? "";
  return {
    status: payload.status ?? "failed",
    result: payload.result ?? "failed",
    message: publicHandheldMessage(message),
    importLogId: payload.importLogId ?? null,
    transactionId: payload.transactionId ?? null,
  };
}

export async function refreshHandheldImportSummary(
  supabase: SupabaseClient,
  importLogId: string,
  file: { fileName: string; deviceId: string; rawText: string | null }
): Promise<void> {
  const { data, error } = await supabase
    .from(HANDHELD_IMPORT_LOG_LINES_TABLE)
    .select("result,line_number,result_message")
    .eq("import_log_id", importLogId);
  if (error) throw new Error(error.message);

  const rows = data ?? [];
  const success = rows.filter((row) => row.result === "applied").length;
  const failed = rows.filter((row) => row.result === "failed").length;
  const skipped = rows.length - success - failed;
  const messages = rows
    .filter((row) => row.result === "failed")
    .slice(0, 20)
    .map((row) => `${row.line_number}行目: ${publicHandheldMessage(String(row.result_message ?? ""))}`);

  const { error: updateError } = await supabase
    .from(HANDHELD_IMPORT_LOGS_TABLE)
    .update({
      file_name: file.fileName,
      device_id: file.deviceId,
      row_count: rows.length,
      success_count: success,
      failed_count: failed,
      skipped_count: skipped,
      status: failed > 0 ? "partial" : "completed",
      error_summary: messages.join(" / "),
      raw_text: file.rawText,
    })
    .eq("id", importLogId);
  if (updateError) throw new Error(updateError.message);
}
