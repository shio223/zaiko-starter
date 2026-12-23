#!/usr/bin/env node
/**
 * 本番専用。2026-12-24 以降の訪問予定と突発だけをサービス実績へ写す。
 * 2026-12-23 までの Excel 正式期間は作らない・上書きしない。
 *
 *   ZAIKO_CUTOVER_TARGET=zaiko-starter node scripts/sync-service-records-from-20261224.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { SYNC_FROM } from "./lib/excel-service-records-parse.mjs";
import { loadEmergencyUnits, loadVisitUnits } from "./lib/production-web-units.mjs";
import {
  PRODUCTION_APP,
  PRODUCTION_PROJECT_REF,
  assertNoTestRows,
  productionServiceRoleKey,
  productionSupabaseUrl,
  requireExecuteConfirm,
  requireProductionTarget,
} from "./lib/zaiko-production-guard.mjs";

const FAR_FUTURE = "2099-12-31";

async function upsertVisit(supabase, unit) {
  const existing = await supabase
    .from("service_records")
    .select("id,record_status,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,notes,category_manual")
    .eq("source_kind", "visit")
    .eq("schedule_id", unit.id)
    .eq("machine_key", unit.machine_key)
    .maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  const snapshot = {
    work_date: unit.work_date,
    customer_name: unit.customer_name,
    site_name: unit.site_name,
    company_name: unit.company_name,
    equipment_name: unit.equipment_name,
    work_content: unit.inspection_type,
    workers: unit.workers,
    unit_index: unit.unit_index,
    record_status: "active",
  };
  if (!existing.data) {
    const inserted = await supabase.from("service_records").insert({
      source_kind: "visit",
      schedule_id: unit.id,
      machine_key: unit.machine_key,
      category: "",
      ...snapshot,
    });
    if (inserted.error) throw new Error(inserted.error.message);
    return "created";
  }
  if (existing.data.record_status === "hidden" || existing.data.record_status === "deleted") {
    return "kept";
  }
  const updated = await supabase.from("service_records").update(snapshot).eq("id", existing.data.id);
  if (updated.error) throw new Error(updated.error.message);
  return "updated";
}

async function upsertEmergency(supabase, unit) {
  const existing = await supabase
    .from("service_records")
    .select("id,record_status")
    .eq("source_kind", "emergency")
    .eq("emergency_id", unit.id)
    .maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  const snapshot = {
    work_date: unit.work_date,
    customer_name: unit.customer_name,
    site_name: unit.site_name,
    company_name: unit.company_name,
    equipment_name: unit.equipment_name,
    work_content: unit.inspection_type,
    workers: unit.workers,
    record_status: "active",
  };
  if (!existing.data) {
    const inserted = await supabase.from("service_records").insert({
      source_kind: "emergency",
      emergency_id: unit.id,
      schedule_id: unit.schedule_id,
      category: "突発",
      ...snapshot,
    });
    if (inserted.error) throw new Error(inserted.error.message);
    return "created";
  }
  if (existing.data.record_status === "hidden" || existing.data.record_status === "deleted") {
    return "kept";
  }
  const updated = await supabase.from("service_records").update(snapshot).eq("id", existing.data.id);
  if (updated.error) throw new Error(updated.error.message);
  return "updated";
}

async function main() {
  requireProductionTarget();
  const execute = requireExecuteConfirm();
  const url = productionSupabaseUrl();
  const supabase = createClient(url, productionServiceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const visits = await loadVisitUnits(supabase, SYNC_FROM, FAR_FUTURE, { requireMachineKey: true });
  const emergencies = await loadEmergencyUnits(supabase, SYNC_FROM, FAR_FUTURE);
  assertNoTestRows([...visits, ...emergencies], ["site_name", "customer_name", "company_name"]);

  const counts = { created: 0, updated: 0, kept: 0 };
  if (execute) {
    for (const unit of visits) {
      counts[await upsertVisit(supabase, unit)] += 1;
    }
    for (const unit of emergencies) {
      counts[await upsertEmergency(supabase, unit)] += 1;
    }
  }

  console.log(
    JSON.stringify(
      {
        execute,
        app: PRODUCTION_APP,
        projectRef: PRODUCTION_PROJECT_REF,
        syncFrom: SYNC_FROM,
        visitUnits: visits.length,
        emergencyUnits: emergencies.length,
        ...counts,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
