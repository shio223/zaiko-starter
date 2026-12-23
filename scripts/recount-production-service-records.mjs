#!/usr/bin/env node
/**
 * 本番の最新予定と Excel 2冊を読み取り専用で照合する。
 * 書き込みはしない。隔離DB・テストデータは対象外。
 *
 *   ZAIKO_CUTOVER_TARGET=zaiko-starter node scripts/recount-production-service-records.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { loadOfficialExcelRows, OVERLAP_FROM, OVERLAP_TO } from "./lib/excel-service-records-parse.mjs";
import { matchRows } from "./lib/overlap-match.mjs";
import { loadOverlapWebUnits } from "./lib/production-web-units.mjs";
import {
  PRODUCTION_APP,
  PRODUCTION_PROJECT_REF,
  PRODUCTION_URL,
  assertNoTestRows,
  fetchAllRows,
  productionServiceRoleKey,
  productionSupabaseUrl,
  requireProductionTarget,
} from "./lib/zaiko-production-guard.mjs";

async function tableExists(supabase, table) {
  const probe = await supabase.from(table).select("id").limit(1);
  if (!probe.error) return true;
  if (/does not exist|could not find|schema cache|42P01|PGRST205/i.test(`${probe.error.code ?? ""} ${probe.error.message ?? ""}`)) {
    return false;
  }
  throw new Error(probe.error.message || probe.error.code || "table probe failed");
}

async function columnExists(supabase, table, column) {
  const probe = await supabase.from(table).select(column).limit(1);
  if (!probe.error) return true;
  if (/column|could not find|42703|schema cache/i.test(`${probe.error.code ?? ""} ${probe.error.message ?? ""}`)) {
    return false;
  }
  throw new Error(probe.error.message || probe.error.code || "column probe failed");
}

async function main() {
  requireProductionTarget();
  const url = productionSupabaseUrl();
  const supabase = createClient(url, productionServiceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const excel = await loadOfficialExcelRows();
  const overlapExcel = excel.dated.filter(
    (row) => row.work_date >= OVERLAP_FROM && row.work_date <= OVERLAP_TO
  );

  const hasMachineKey = await columnExists(supabase, "schedule_equipment_units", "machine_key");
  const webUnits = await loadOverlapWebUnits(supabase, hasMachineKey);
  assertNoTestRows(webUnits, ["site_name", "customer_name", "company_name"]);

  const matched = matchRows(overlapExcel, webUnits);
  const hasRecords = await tableExists(supabase, "service_records");
  let records = null;
  if (hasRecords) {
    const importRows = await fetchAllRows(() =>
      supabase
        .from("service_records")
        .select("id,work_date,record_status,source_kind,company_name,site_name")
        .eq("source_kind", "import")
        .order("id", { ascending: true })
    );
    const activeImport = importRows.filter((row) => row.record_status === "active");
    records = {
      importTotal: importRows.length,
      importActive: activeImport.length,
      importDated: activeImport.filter((row) => row.work_date).length,
      importUndated: activeImport.filter((row) => !row.work_date).length,
    };
    assertNoTestRows(importRows, ["company_name", "site_name"]);
  }

  const report = {
    readonly: true,
    app: PRODUCTION_APP,
    projectRef: PRODUCTION_PROJECT_REF,
    productionUrl: PRODUCTION_URL,
    excel: {
      files: excel.files.map((file) => file.name),
      dated: excel.dated.length,
      pending: excel.pending.length,
      overlapExcel: overlapExcel.length,
    },
    schema: {
      machineKey: hasMachineKey,
      serviceRecords: hasRecords,
    },
    overlap: {
      webUnitCount: webUnits.length,
      autoMatchCount: matched.auto.length,
      reviewMatchCount: matched.review.length,
      excelOnlyCount: matched.excelOnly.length,
      webOnlyCount: matched.webOnly.length,
      review: matched.review.map((item) => ({
        work_date: item.excel.work_date,
        excel_company: item.excel.company_name,
        excel_equipment: item.excel.equipment_name,
        web_kind: item.web.kind,
        web_company: item.web.site_name || item.web.customer_name,
        web_equipment: item.web.equipment_name,
      })),
      excelOnly: matched.excelOnly.map((row) => ({
        work_date: row.work_date,
        company_name: row.company_name,
        equipment_name: row.equipment_name,
      })),
      webOnly: matched.webOnly.map((row) => ({
        work_date: row.work_date,
        kind: row.kind,
        company_name: row.site_name || row.customer_name,
        equipment_name: row.equipment_name,
      })),
    },
    records,
    notes: [
      "要確認は結合・削除しない。両方保持する。",
      "自動一致の非表示は公開前の一度限り処理で行う。",
      "件数は本番適用直前に再実行して確定する。",
    ],
  };
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
