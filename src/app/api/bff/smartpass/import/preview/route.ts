import { NextResponse } from "next/server";
import { requireSmartpassImportAdmin } from "@/lib/smartpass/import-auth";
import {
  fetchSmartpassCatalogRows,
  isMissingSmartpassImportSupport,
  smartpassCatalogStamp,
} from "@/lib/smartpass/catalog-store";
import {
  planSmartpassCsvImport,
  readSmartpassCsvImportRequest,
  SMARTPASS_CSV_MAX_PAYLOAD_BYTES,
} from "@/lib/smartpass/csv-import";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

export const maxDuration = 60;

const NOT_READY = {
  error: "SmartPassのテーブルがまだありません。在庫の品番・数量・金額は変更していません。",
  code: "smartpass_not_ready",
};

/** 確認用。カタログを読むだけで、書き込みはしない。 */
export async function POST(request: Request) {
  const auth = await requireSmartpassImportAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }
  if (payloadTooLarge(request)) {
    return NextResponse.json(
      {
        error:
          "送信データが大きすぎます。登録は始めていません。ファイルを分けるか、管理者に連絡してください。",
      },
      { status: 413 }
    );
  }

  let parsed;
  try {
    parsed = readSmartpassCsvImportRequest(await request.json());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "リクエスト形式が不正です。" },
      { status: 400 }
    );
  }

  const catalog = await fetchSmartpassCatalogRows(createSupabaseAdmin());
  if ("error" in catalog) {
    if (isMissingSmartpassImportSupport(catalog.error)) {
      return NextResponse.json(NOT_READY, { status: 503 });
    }
    return NextResponse.json({ error: catalog.error }, { status: 500 });
  }

  const plan = planSmartpassCsvImport({
    filename: parsed.filename,
    extract: parsed.extract,
    catalog: catalog.rows,
  });

  return NextResponse.json(
    {
      filename: plan.filename,
      sourceRowCount: plan.sourceRowCount,
      newCount: plan.newCount,
      registeredCount: plan.registeredCount,
      amountUpdateCount: plan.amountUpdateCount,
      duplicateCount: plan.duplicateCount,
      errorCount: plan.errorCount,
      conflictCount: plan.conflictCount,
      hasStandardAmountColumn: plan.hasStandardAmountColumn,
      hasOrderAmountColumn: plan.hasOrderAmountColumn,
      amountOrigin: plan.amountOrigin,
      unmatchedCount: plan.unmatchedCount,
      matchedParentCount: plan.matchedParentCount,
      unchangedCount: plan.unchangedCount,
      missingAmountCount: plan.missingAmountCount,
      parentMatchCount: plan.parentMatchCount,
      partMatchCount: plan.partMatchCount,
      errors: plan.errors,
      conflicts: plan.conflicts,
      unmatched: plan.unmatched,
      preview: plan.preview,
      updates: plan.updates,
      unchanged: plan.unchanged,
      catalogStamp: smartpassCatalogStamp(catalog.rows),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

function payloadTooLarge(request: Request): boolean {
  const length = Number(request.headers.get("content-length") ?? "");
  return Number.isFinite(length) && length > SMARTPASS_CSV_MAX_PAYLOAD_BYTES;
}
