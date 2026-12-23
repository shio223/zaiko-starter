#!/usr/bin/env node
/**
 * 本番専用。Excel 2冊をサービス実績へ移行する。隔離DBのコピーはしない。
 * 既定は読み取りのみ。書き込みは --execute --confirm-zaiko-starter かつ ZAIKO_PRODUCTION_CUTOVER=1。
 *
 *   ZAIKO_CUTOVER_TARGET=zaiko-starter node scripts/migrate-excel-service-records-production.mjs
 */
import { createClient } from "@supabase/supabase-js";
import {
  EXPECTED_DATED,
  EXPECTED_IMPORT,
  EXPECTED_PENDING,
  fieldMismatches,
  loadOfficialExcelRows,
  payloadOf,
  sourceKeyOf,
} from "./lib/excel-service-records-parse.mjs";
import {
  PRODUCTION_APP,
  PRODUCTION_PROJECT_REF,
  assertNoTestRows,
  fetchAllRows,
  productionServiceRoleKey,
  productionSupabaseUrl,
  requireExecuteConfirm,
  requireProductionTarget,
} from "./lib/zaiko-production-guard.mjs";

async function main() {
  requireProductionTarget();
  const execute = requireExecuteConfirm();
  const url = productionSupabaseUrl();
  const supabase = createClient(url, productionServiceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const excel = await loadOfficialExcelRows();
  const existingRows = await fetchAllRows(() =>
    supabase
      .from("service_records")
      .select("id,source_file,source_sheet,source_row,source_kind,company_name,site_name")
      .eq("source_kind", "import")
      .order("id", { ascending: true })
  );
  assertNoTestRows(existingRows, ["company_name", "site_name"]);

  const existingKeys = new Set(
    existingRows.map((row) => `${row.source_file}:${row.source_sheet}:${row.source_row}`)
  );
  const toInsert = excel.all.filter((row) => !existingKeys.has(sourceKeyOf(row)));

  const summary = {
    execute,
    app: PRODUCTION_APP,
    projectRef: PRODUCTION_PROJECT_REF,
    files: excel.files.map((file) => file.name),
    dated: excel.dated.length,
    pending: excel.pending.length,
    existingImport: existingKeys.size,
    toInsert: toInsert.length,
  };

  if (!execute) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  let batchId = null;
  if (toInsert.length > 0) {
    const batch = await supabase
      .from("service_record_import_batches")
      .insert({
        status: "confirmed",
        preview: summary,
        confirmed_at: new Date().toISOString(),
      })
      .select("id")
      .maybeSingle();
    if (batch.error) throw new Error(batch.error.message);
    batchId = batch.data.id;
    for (let i = 0; i < toInsert.length; i += 100) {
      const chunk = toInsert.slice(i, i + 100).map((row) => payloadOf(row, batchId));
      const inserted = await supabase.from("service_records").insert(chunk);
      if (inserted.error) throw new Error(inserted.error.message);
    }
  }

  const savedRows = await fetchAllRows(() =>
    supabase
      .from("service_records")
      .select(
        "id,work_date,work_date_text,company_name,equipment_name,machine_number,category,work_content,work_hours,customer_contact,workers,report_status,spass_status,slip_number,notes,source_file,source_sheet,source_row,source_month,import_locked,record_status"
      )
      .eq("source_kind", "import")
      .eq("import_locked", true)
      .order("id", { ascending: true })
  );
  const byKey = new Map(
    savedRows.map((row) => [`${row.source_file}:${row.source_sheet}:${row.source_row}`, row])
  );
  const missing = [];
  const mismatches = [];
  for (const row of excel.all) {
    const db = byKey.get(sourceKeyOf(row));
    if (!db) {
      missing.push(sourceKeyOf(row));
      continue;
    }
    const fields = fieldMismatches(row, db);
    if (fields.length) mismatches.push({ key: sourceKeyOf(row), fields });
  }
  const datedSaved = savedRows.filter((row) => row.work_date && row.record_status === "active");
  const pendingSaved = savedRows.filter((row) => !row.work_date && row.record_status === "active");
  const result = {
    ...summary,
    inserted: toInsert.length,
    savedImport: savedRows.length,
    savedDated: datedSaved.length,
    savedPending: pendingSaved.length,
    missing,
    mismatches,
  };
  console.log(JSON.stringify(result, null, 2));
  if (
    missing.length ||
    mismatches.length ||
    datedSaved.length !== EXPECTED_DATED ||
    pendingSaved.length !== EXPECTED_PENDING ||
    savedRows.length !== EXPECTED_IMPORT
  ) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
