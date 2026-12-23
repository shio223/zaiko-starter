#!/usr/bin/env node
/**
 * 隔離DB専用。2026-11-30〜12-23 の自動一致だけ、予定由来の実績行を画面から隠す。
 * Excel実績と予定そのものは削除しない。要確認は隠さない。
 *
 *   node scripts/resolve-excel-overlap-isolated.mjs
 *   node scripts/resolve-excel-overlap-isolated.mjs --execute
 */
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";

const OVERLAP_FROM = "2026-11-30";
const OVERLAP_TO = "2026-12-23";
const ISOLATED_URL = process.env.ZAIKO_ISOLATED_SUPABASE_URL || "http://127.0.0.1:54321";
const KEY_FILE = process.env.ZAIKO_ISOLATED_SERVICE_JWT || "/tmp/zaiko-isolated-service.jwt";
const EXECUTE = process.argv.includes("--execute");

function compact(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/\u3000/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}
function companyCore(value) {
  return compact(value).replace(/株式会社|有限会社|\(株\)|\(有\)|㈱|㈲/g, "");
}
function similarCompany(a, b) {
  const left = companyCore(a);
  const right = companyCore(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}
function similarEquip(a, b) {
  const left = compact(a).replace(/[^0-9a-z]/g, "");
  const right = compact(b).replace(/[^0-9a-z]/g, "");
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}
function assertIsolated(url) {
  const parsed = new URL(url);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`隔離DB以外へは接続しません: ${url}`);
  }
}

async function loadWebUnits(supabase) {
  const visits = await supabase
    .from("schedules")
    .select("id,schedule_date,site_name,customer_name")
    .eq("entry_type", "visit")
    .gte("schedule_date", OVERLAP_FROM)
    .lte("schedule_date", OVERLAP_TO);
  if (visits.error) throw new Error(visits.error.message);
  const ids = (visits.data ?? []).map((row) => row.id);
  const units = ids.length
    ? await supabase
        .from("schedule_equipment_units")
        .select("schedule_id,machine_key,equipment_name,inspection_type")
        .in("schedule_id", ids)
    : { data: [], error: null };
  if (units.error) throw new Error(units.error.message);
  const bySchedule = new Map((visits.data ?? []).map((row) => [row.id, row]));
  const visitUnits = (units.data ?? []).flatMap((unit) => {
    const schedule = bySchedule.get(unit.schedule_id);
    if (!schedule) return [];
    return [{
      id: schedule.id,
      kind: "visit",
      machine_key: unit.machine_key,
      work_date: schedule.schedule_date,
      site_name: schedule.site_name ?? "",
      customer_name: schedule.customer_name ?? "",
      equipment_name: unit.equipment_name ?? "",
      inspection_type: unit.inspection_type ?? "",
    }];
  });
  const emergencies = await supabase
    .from("schedule_emergencies")
    .select("id,site_name,customer_name,equipment_name,inspection_type,started_at,received_at,created_at,status");
  if (emergencies.error) throw new Error(emergencies.error.message);
  const emergencyUnits = (emergencies.data ?? [])
    .filter((row) => row.status !== "cancelled")
    .map((row) => {
      const stamp = row.started_at || row.received_at || row.created_at;
      const workDate = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(stamp));
      return {
        id: row.id,
        kind: "emergency",
        machine_key: null,
        work_date: workDate,
        site_name: row.site_name ?? "",
        customer_name: row.customer_name ?? "",
        equipment_name: row.equipment_name ?? "",
        inspection_type: row.inspection_type ?? "",
      };
    })
    .filter((row) => row.work_date >= OVERLAP_FROM && row.work_date <= OVERLAP_TO);
  return [...visitUnits, ...emergencyUnits];
}

function webKey(web) {
  if (web.machine_key) return `${web.kind}:${web.id}:${web.machine_key}`;
  return `${web.kind}:${web.id}:${web.equipment_name}:${web.inspection_type}`;
}

function matchRows(excelRows, webUnits) {
  const usedWeb = new Set();
  const auto = [];
  const review = [];
  const excelOnly = [];
  for (const excel of excelRows) {
    const candidates = webUnits.filter((web) => web.work_date === excel.work_date && !usedWeb.has(webKey(web)));
    const scored = candidates
      .map((web) => {
        const company = similarCompany(excel.company_name, web.site_name) || similarCompany(excel.company_name, web.customer_name);
        const equip = similarEquip(excel.equipment_name, web.equipment_name);
        return { web, company, equip, score: (company ? 2 : 0) + (equip ? 2 : 0) };
      })
      .filter((item) => item.score >= 2)
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best) {
      excelOnly.push(excel);
      continue;
    }
    usedWeb.add(webKey(best.web));
    const item = { excel, web: best.web };
    if (best.company && best.equip) auto.push(item);
    else review.push(item);
  }
  const webOnly = webUnits.filter((web) => !usedWeb.has(webKey(web)));
  return { auto, review, excelOnly, webOnly };
}

async function main() {
  assertIsolated(ISOLATED_URL);
  const key = fs.readFileSync(KEY_FILE, "utf8").trim();
  const supabase = createClient(ISOLATED_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const excel = await supabase
    .from("service_records")
    .select("id,work_date,company_name,equipment_name,work_content,workers,source_file,source_sheet,source_row")
    .eq("source_kind", "import")
    .eq("record_status", "active")
    .gte("work_date", OVERLAP_FROM)
    .lte("work_date", OVERLAP_TO);
  if (excel.error) throw new Error(excel.error.message);
  const webUnits = await loadWebUnits(supabase);
  const matched = matchRows(excel.data ?? [], webUnits);

  let hidden = 0;
  if (EXECUTE) {
    for (const item of matched.auto) {
      const patch = item.web.kind === "visit"
        ? { matched_schedule_id: item.web.id }
        : { matched_emergency_id: item.web.id };
      const marked = await supabase.from("service_records").update(patch).eq("id", item.excel.id);
      if (marked.error) throw new Error(marked.error.message);
      let query = supabase.from("service_records").update({ record_status: "hidden" }).eq("record_status", "active");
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
    execute: EXECUTE,
    autoMatchCount: matched.auto.length,
    reviewMatchCount: matched.review.length,
    excelOnlyCount: matched.excelOnly.length,
    webOnlyCount: matched.webOnly.length,
    hiddenVisitOrEmergency: hidden,
    review: matched.review.map((item) => ({
      work_date: item.excel.work_date,
      excel_company: item.excel.company_name,
      excel_equipment: item.excel.equipment_name,
      excel_content: item.excel.work_content,
      excel_workers: item.excel.workers,
      web_kind: item.web.kind,
      web_company: item.web.site_name || item.web.customer_name,
      web_equipment: item.web.equipment_name,
      web_content: item.web.inspection_type,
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
  };
  fs.writeFileSync("/tmp/zaiko-excel-overlap-resolved.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    execute: report.execute,
    autoMatchCount: report.autoMatchCount,
    reviewMatchCount: report.reviewMatchCount,
    excelOnlyCount: report.excelOnlyCount,
    webOnlyCount: report.webOnlyCount,
    hiddenVisitOrEmergency: report.hiddenVisitOrEmergency,
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
