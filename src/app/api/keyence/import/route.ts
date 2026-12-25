import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  applyHandheldStockLine,
  HandheldLineUnavailableError,
  refreshHandheldImportSummary,
} from "@/lib/keyence/handheld-line";
import { handheldFileLineKey } from "@/lib/keyence/import-identity";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import type { KeyenceApplyResult } from "@/lib/types/keyence-import";
import { parseKeyenceLogText } from "@/lib/utils/keyence-parser";
import { sha256Hex } from "@/lib/utils/sha256";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow } from "@/lib/operation-log/record";

type ImportRequestBody = {
  fileName?: string;
  fileContent?: string;
  fileContentHash?: string;
};

export async function POST(request: Request) {
  return withBusinessIdempotency(request, "keyence/import", () => postKeyenceImport(request));
}

async function postKeyenceImport(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: ImportRequestBody;
  try {
    body = (await request.json()) as ImportRequestBody;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const fileName = (body.fileName ?? "").trim() || "unknown.txt";
  const fileContent = body.fileContent ?? "";
  const clientHash = (body.fileContentHash ?? "").trim().toLowerCase();
  if (!fileContent) {
    return NextResponse.json({ error: "ファイル内容が空です。" }, { status: 400 });
  }

  const fileContentHash = (await sha256Hex(fileContent)).toLowerCase();
  if (clientHash && clientHash !== fileContentHash) {
    return NextResponse.json({ error: "ファイルハッシュが一致しません。" }, { status: 400 });
  }

  const parsed = parseKeyenceLogText(fileContent, fileName);
  if (parsed.rows.length === 0) {
    return NextResponse.json(
      { error: parsed.parseErrors.join(" ") || "取り込めるデータがありません。" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseAdmin();
  const deviceId = parsed.rows.find((row) => row.device_id)?.device_id ?? "";
  let success = 0;
  let alreadyApplied = 0;
  let unregistered = 0;
  let mode3Skipped = 0;
  let failed = 0;
  let skippedOther = 0;
  const errors: string[] = [];
  const failures: KeyenceApplyResult["failures"] = [];
  let importLogId: string | undefined;
  const appliedDetails: Array<{
    targetId: string | null;
    targetName: string;
    action: string;
    before: unknown;
    after: unknown;
  }> = [];

  try {
    for (const row of parsed.rows) {
      const outcome = await applyHandheldStockLine(supabase, {
        fileHash: fileContentHash,
        fileName,
        logKind: parsed.logKind === "unknown" ? "inout" : parsed.logKind,
        deviceId,
        rowCount: parsed.rows.length,
        lineKey: handheldFileLineKey(row.lineNumber),
        lineNumber: row.lineNumber,
        scannedAt: row.scanned_at,
        lineDeviceId: row.device_id,
        mode: row.mode,
        staffCode: row.staff_code,
        shelfCode: row.shelf_code,
        partNumber: row.part_number,
        quantity: row.quantity,
        comment: `KEYENCE ${fileName}`,
      });
      if (outcome.importLogId) importLogId = outcome.importLogId;
      const kind = outcome.status === "already" ? outcome.result : outcome.status;
      if (outcome.status === "already" && outcome.result === "applied") {
        alreadyApplied += 1;
        continue;
      }
      if (kind === "applied") {
        success += 1;
        const afterTx = outcome.transactionId
          ? await snapshotRow(supabase, "inventory_transactions", outcome.transactionId)
          : null;
        appliedDetails.push({
          targetId: outcome.transactionId,
          targetName: row.part_number,
          action: "import",
          before: afterTx
            ? { quantity: (afterTx as { previous_stock?: number }).previous_stock ?? null }
            : null,
          after: afterTx ?? {
            part_number: row.part_number,
            quantity: row.quantity,
            line_number: row.lineNumber,
          },
        });
        continue;
      }
      if (kind === "skipped_mode3") {
        mode3Skipped += 1;
        continue;
      }
      if (kind === "skipped_unregistered") {
        unregistered += 1;
        continue;
      }
      if (kind === "skipped_other") {
        skippedOther += 1;
        continue;
      }
      failed += 1;
      const message = outcome.message || "入出庫処理に失敗しました。";
      errors.push(`${row.lineNumber}行目: ${message}`);
      failures.push({
        lineNumber: row.lineNumber,
        partNumber: row.part_number,
        message,
      });
    }
  } catch (err) {
    const message =
      err instanceof HandheldLineUnavailableError
        ? err.message
        : err instanceof Error
          ? err.message
          : "KEYENCE取込に失敗しました。";
    const status = err instanceof HandheldLineUnavailableError ? 503 : 500;
    return NextResponse.json({ error: message }, { status });
  }

  if (importLogId) {
    try {
      await refreshHandheldImportSummary(supabase, importLogId, {
        fileName,
        deviceId,
        rawText: fileContent.length > 200_000 ? null : fileContent,
      });
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "監査ログの更新に失敗しました。");
    }
  }

  const result: KeyenceApplyResult = {
    success,
    alreadyApplied,
    unregistered,
    mode3Skipped,
    failed,
    skippedOther,
    errors,
    failures,
    importLogId,
    rejectedDuplicate: false,
  };
  if (success > 0) {
    await auditWrite(request, {
      feature: "handheld",
      action: "import",
      targetId: importLogId ?? null,
      targetName: fileName,
      summary: `KEYENCE取込: 成功${success}件`,
      after: {
        fileName,
        success,
        alreadyApplied,
        unregistered,
        mode3Skipped,
        failed,
        skippedOther,
        importLogId: importLogId ?? null,
      },
      details: appliedDetails,
    });
  }
  return NextResponse.json(result);
}
