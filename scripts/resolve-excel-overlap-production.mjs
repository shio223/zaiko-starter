#!/usr/bin/env node
/**
 * 本番専用。2026-11-30〜12-23 の予定由来実績を一度だけ作り、自動一致だけ画面から隠す。
 * 要確認21件相当は両方残す。Excelのみ・予定のみも残す。削除しない。
 *
 *   ZAIKO_CUTOVER_TARGET=zaiko-starter node scripts/resolve-excel-overlap-production.mjs
 */
import { createClient } from "@supabase/supabase-js";
import {
  EXPECTED_IMPORT,
  OVERLAP_FROM,
  OVERLAP_TO,
  loadOfficialExcelRows,
  sourceKeyOf,
} from "./lib/excel-service-records-parse.mjs";
import { matchRows } from "./lib/overlap-match.mjs";
import { loadOverlapWebUnits } from "./lib/production-web-units.mjs";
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

async function materializeOverlap(supabase, webUnits) {
  let createdVisit = 0;
  let createdEmergency = 0;
  for (const unit of webUnits) {
    if (unit.kind === "visit") {
      const existing = await supabase
        .from("service_records")
        .select("id")
        .eq("source_kind", "visit")
        .eq("schedule_id", unit.id)
        .eq("machine_key", unit.machine_key)
        .maybeSingle();
      if (existing.error) throw new Error(existing.error.message);
      if (existing.data) continue;
      const inserted = await supabase.from("service_records").insert({
        source_kind: "visit",
        schedule_id: unit.id,
        machine_key: unit.machine_key,
        work_date: unit.work_date,
        customer_name: unit.customer_name,
        site_name: unit.site_name,
        company_name: unit.company_name,
        equipment_name: unit.equipment_name,
        work_content: unit.inspection_type,
        workers: unit.workers,
        unit_index: unit.unit_index,
        category: "",
        record_status: "active",
      });
      if (inserted.error) throw new Error(inserted.error.message);
      createdVisit += 1;
      continue;
    }
    const existing = await supabase
      .from("service_records")
      .select("id")
      .eq("source_kind", "emergency")
      .eq("emergency_id", unit.id)
      .maybeSingle();
    if (existing.error) throw new Error(existing.error.message);
    if (existing.data) continue;
    const inserted = await supabase.from("service_records").insert({
      source_kind: "emergency",
      emergency_id: unit.id,
      schedule_id: unit.schedule_id,
      work_date: unit.work_date,
      customer_name: unit.customer_name,
      site_name: unit.site_name,
      company_name: unit.company_name,
      equipment_name: unit.equipment_name,
      work_content: unit.inspection_type,
      workers: unit.workers,
      category: "突発",
      record_status: "active",
    });
    if (inserted.error) throw new Error(inserted.error.message);
    createdEmergency += 1;
  }
  return { createdVisit, createdEmergency };
}

async function main() {
  requireProductionTarget();
  const execute = requireExecuteConfirm();
  const url = productionSupabaseUrl();
  const supabase = createClient(url, productionServiceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const importCount = await supabase
    .from("service_records")
    .select("id", { count: "exact", head: true })
    .eq("source_kind", "import")
    .eq("record_status", "active");
  if (importCount.error) throw new Error(importCount.error.message);
  if ((importCount.count ?? 0) !== EXPECTED_IMPORT) {
    throw new Error(`Excel取込が ${EXPECTED_IMPORT} 件ではありません: ${importCount.count ?? 0}`);
  }

  const importedRows = await fetchAllRows(() =>
    supabase
      .from("service_records")
      .select("id,work_date,company_name,site_name,equipment_name,work_content,workers,source_file,source_sheet,source_row")
      .eq("source_kind", "import")
      .eq("record_status", "active")
      .gte("work_date", OVERLAP_FROM)
      .lte("work_date", OVERLAP_TO)
      .order("id", { ascending: true })
  );
  assertNoTestRows(importedRows, ["company_name", "site_name"]);
  const importedByKey = new Map(
    importedRows.map((row) => [`${row.source_file}:${row.source_sheet}:${row.source_row}`, row])
  );
  const excelOfficial = await loadOfficialExcelRows();
  const excelRows = excelOfficial.dated
    .filter((row) => row.work_date >= OVERLAP_FROM && row.work_date <= OVERLAP_TO)
    .map((row) => {
      const saved = importedByKey.get(sourceKeyOf(row));
      if (!saved) throw new Error(`重ね合わせのExcel行が本番にありません: ${sourceKeyOf(row)}`);
      return { ...row, id: saved.id, company_name: saved.company_name, equipment_name: saved.equipment_name };
    });
  if (excelRows.length !== importedRows.length) {
    throw new Error(`重ね合わせExcel件数が一致しません: file=${excelRows.length} db=${importedRows.length}`);
  }

  const webUnits = await loadOverlapWebUnits(supabase, true);
  assertNoTestRows(webUnits, ["site_name", "customer_name", "company_name"]);
  const matched = matchRows(excelRows, webUnits);

  let created = { createdVisit: 0, createdEmergency: 0 };
  let hidden = 0;
  if (execute) {
    created = await materializeOverlap(supabase, webUnits);
    for (const item of matched.auto) {
      const patch =
        item.web.kind === "visit"
          ? { matched_schedule_id: item.web.id }
          : { matched_emergency_id: item.web.id };
      const marked = await supabase.from("service_records").update(patch).eq("id", item.excel.id);
      if (marked.error) throw new Error(marked.error.message);
      let query = supabase
        .from("service_records")
        .update({ record_status: "hidden" })
        .eq("record_status", "active");
      if (item.web.kind === "visit") {
        query = query.eq("source_kind", "visit").eq("schedule_id", item.web.id);
        if (item.web.machine_key) query = query.eq("machine_key", item.web.machine_key);
      } else {
        query = query.eq("source_kind", "emergency").eq("emergency_id", item.web.id);
      }
      const hid = await query.select("id");
      if (hid.error) throw new Error(hid.error.message);
      hidden += (hid.data ?? []).length;
    }
  }

  const report = {
    execute,
    app: PRODUCTION_APP,
    projectRef: PRODUCTION_PROJECT_REF,
    autoMatchCount: matched.auto.length,
    reviewMatchCount: matched.review.length,
    excelOnlyCount: matched.excelOnly.length,
    webOnlyCount: matched.webOnly.length,
    createdVisit: created.createdVisit,
    createdEmergency: created.createdEmergency,
    hiddenVisitOrEmergency: hidden,
    reviewKeptBothSides: matched.review.length,
    review: matched.review.map((item) => ({
      work_date: item.excel.work_date,
      excel_company: item.excel.company_name,
      excel_equipment: item.excel.equipment_name,
      web_kind: item.web.kind,
      web_company: item.web.site_name || item.web.customer_name,
      web_equipment: item.web.equipment_name,
    })),
  };
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
