import { NextResponse } from "next/server";
import { requireSmartpassImportAdmin } from "@/lib/smartpass/import-auth";
import {
  fetchSmartpassCatalogRows,
  isMissingSmartpassImportSupport,
} from "@/lib/smartpass/catalog-store";
import {
  canStartSmartpassCsvImport,
  orderAmountFromStandard,
  planSmartpassCsvImport,
  readSmartpassCsvImportCommit,
  SMARTPASS_CSV_MAX_PAYLOAD_BYTES,
} from "@/lib/smartpass/csv-import";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";

export const maxDuration = 60;

const NOT_READY = {
  error:
    "SmartPassの取り込み関数がまだありません。在庫の品番・数量・金額は変更していません。",
  code: "smartpass_import_not_ready",
};

const STALE = {
  error:
    "確認後にカタログが変わったため、取り込みを止めています。CSVを選び直してください。在庫の品番・数量・金額は変更していません。",
  code: "smartpass_catalog_changed",
};

/** 画面のCSV利用可否。端末区分はサーバーの登録情報で判定する。 */
export async function GET(request: Request) {
  const auth = await requireSmartpassImportAdmin(request);
  if (!auth.ok) {
    return NextResponse.json(
      { canImport: false },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    { canImport: true },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** 確認後の取り込み。1つのRPCで追加・金額更新・履歴保存を行い、失敗時は全体を戻す。 */
export async function POST(request: Request) {
  return withBusinessIdempotency(request, "smartpass/import", () => postSmartpassImport(request));
}

async function postSmartpassImport(request: Request) {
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
    parsed = readSmartpassCsvImportCommit(await request.json());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "リクエスト形式が不正です。" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseAdmin();
  const replay = await findImportByRequestId(supabase, parsed.requestId);
  if ("error" in replay) {
    if (isMissingSmartpassImportSupport(replay.error)) {
      return NextResponse.json(NOT_READY, { status: 503 });
    }
    return NextResponse.json({ error: replay.error }, { status: 500 });
  }
  if (replay.row) {
    return NextResponse.json(replay.row, { headers: { "Cache-Control": "no-store" } });
  }

  const catalog = await fetchSmartpassCatalogRows(supabase);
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
  if (
    parsed.extract.amountOrigin === "item-history" &&
    plan.writeRows.some((row) => {
      if (row.standard_amount === null || row.order_amount === null) return true;
      const expected = orderAmountFromStandard(row.standard_amount);
      return expected === null || Math.abs(expected - row.order_amount) >= 0.001;
    })
  ) {
    return NextResponse.json(
      {
        error:
          "発注金額が標準金額の75%と一致しないため、取り込みを止めています。在庫の品番・数量・金額は変更していません。",
      },
      { status: 409 }
    );
  }
  if (!canStartSmartpassCsvImport(plan)) {
    return NextResponse.json(
      {
        error:
          plan.errorCount > 0 || plan.conflictCount > 0
            ? "エラーまたは金額の競合があるため、取り込みを止めています。"
            : "追加または金額更新の対象がありません。",
        plan: {
          errorCount: plan.errorCount,
          conflictCount: plan.conflictCount,
          newCount: plan.newCount,
          amountUpdateCount: plan.amountUpdateCount,
        },
      },
      { status: 409 }
    );
  }

  const rpc = await supabase.rpc("apply_smartpass_csv_import", {
    p_payload: {
      filename: plan.filename,
      source_row_count: plan.sourceRowCount,
      unique_count: parsed.extract.rows.length,
      duplicate_count: plan.duplicateCount,
      request_id: parsed.requestId,
      catalog_stamp: parsed.expectedCatalogStamp,
      rows: plan.writeRows,
    },
  });
  if (rpc.error) {
    if (isMissingSmartpassImportSupport(rpc.error.message)) {
      return NextResponse.json(NOT_READY, { status: 503 });
    }
    if (/確認後にカタログが変わった/.test(rpc.error.message)) {
      return NextResponse.json(STALE, { status: 409 });
    }
    return NextResponse.json(
      {
        error: "取り込みに失敗したため、変更は取り消しました。在庫の品番・数量・金額は変更していません。",
      },
      { status: 500 }
    );
  }

  const result = rpc.data as {
    import_id?: string;
    inserted_count?: number;
    updated_count?: number;
    skipped_duplicate_count?: number;
    replayed?: boolean;
  } | null;

  if (result?.replayed !== true) {
    await auditWrite(request, {
      feature: "smartpass",
      action: "import",
      targetId: result?.import_id ?? null,
      targetName: plan.filename,
      summary: `SmartPass取込: 追加${result?.inserted_count ?? 0}件 / 更新${result?.updated_count ?? 0}件`,
      after: {
        importId: result?.import_id ?? null,
        filename: plan.filename,
        insertedCount: result?.inserted_count ?? 0,
        updatedCount: result?.updated_count ?? 0,
        skippedDuplicateCount: result?.skipped_duplicate_count ?? 0,
      },
      details: plan.writeRows.map((row) => ({
        targetName: [row.parent_part_number, row.model_number, row.model_name].filter(Boolean).join(" / "),
        action: row.expected_exists ? "update" : "create",
        before: row.expected_exists
          ? {
              parent_part_number: row.parent_part_number,
              model_number: row.model_number,
              model_name: row.model_name,
              standard_amount: row.expected_standard_amount,
              order_amount: row.expected_order_amount,
            }
          : null,
        after: {
          parent_part_number: row.parent_part_number,
          model_number: row.model_number,
          model_name: row.model_name,
          standard_amount: row.standard_amount,
          order_amount: row.order_amount,
        },
      })),
    });
  }

  return NextResponse.json(
    {
      importId: result?.import_id ?? null,
      insertedCount: result?.inserted_count ?? 0,
      updatedCount: result?.updated_count ?? 0,
      skippedDuplicateCount: result?.skipped_duplicate_count ?? 0,
      replayed: result?.replayed === true,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

function payloadTooLarge(request: Request): boolean {
  const length = Number(request.headers.get("content-length") ?? "");
  return Number.isFinite(length) && length > SMARTPASS_CSV_MAX_PAYLOAD_BYTES;
}

async function findImportByRequestId(
  supabase: ReturnType<typeof createSupabaseAdmin>,
  requestId: string
): Promise<
  | {
      row: {
        importId: string;
        insertedCount: number;
        updatedCount: number;
        skippedDuplicateCount: number;
        replayed: true;
      } | null;
    }
  | { error: string }
> {
  const result = await supabase
    .from("smartpass_imports")
    .select("id,inserted_count,updated_count,skipped_duplicate_count")
    .eq("request_id", requestId)
    .maybeSingle();
  if (result.error) return { error: result.error.message };
  if (!result.data) return { row: null };
  return {
    row: {
      importId: String(result.data.id ?? ""),
      insertedCount: Number(result.data.inserted_count ?? 0),
      updatedCount: Number(result.data.updated_count ?? 0),
      skippedDuplicateCount: Number(result.data.skipped_duplicate_count ?? 0),
      replayed: true,
    },
  };
}
