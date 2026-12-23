#!/usr/bin/env node
/**
 * 隔離DB専用。渡したExcel 2冊をサービス実績へ一度だけ移行する。
 * 本番URLでは動かない。既定は読み取りのみ。書き込みは --execute。
 *
 * 使い方:
 *   node scripts/migrate-excel-service-records.mjs
 *   node scripts/migrate-excel-service-records.mjs --execute
 */
import { createClient } from "@supabase/supabase-js";
import ExcelJS from "exceljs";
import fs from "node:fs";
import path from "node:path";

const EXCEL_OFFICIAL_FROM = "2025-06-01";
const EXCEL_OFFICIAL_TO = "2026-12-23";
const OVERLAP_FROM = "2026-11-30";
const OVERLAP_TO = "2026-12-23";
const DOWNLOADS = "/Users/shiota/Downloads";
const ISOLATED_URL = process.env.ZAIKO_ISOLATED_SUPABASE_URL || "http://127.0.0.1:54321";
const KEY_FILE = process.env.ZAIKO_ISOLATED_SERVICE_JWT || "/tmp/zaiko-isolated-service.jwt";
const EXECUTE = process.argv.includes("--execute");

const FIELD_KEYS = [
  "work_date",
  "company_name",
  "equipment_name",
  "machine_number",
  "category",
  "work_content",
  "work_hours",
  "customer_contact",
  "workers",
  "report_status",
  "spass_status",
  "slip_number",
  "notes",
];

function pad(value) {
  return String(value).padStart(2, "0");
}

function isoDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

function excelSerialToIso(serial) {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const utc = Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000;
  const date = new Date(utc);
  return isoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function cellText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) {
    return isoDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate()) ?? "";
  }
  if (typeof value === "object") {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join("");
    if (typeof value.text === "string") return value.text;
    if ("result" in value) return cellText(value.result);
    if ("formula" in value) return "";
  }
  return String(value);
}

function cellDisplay(cell) {
  if (cell.value instanceof Date) return cellText(cell.value);
  const text = typeof cell.text === "string" ? cell.text : "";
  if (text !== "") return text;
  return cellText(cell.value);
}

function parseWorkDate(value, sheetYear) {
  if (value instanceof Date) {
    const iso = isoDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
    return { iso, text: iso ?? "" };
  }
  if (typeof value === "number") {
    const iso = excelSerialToIso(value);
    return { iso, text: iso ?? String(value) };
  }
  const text = cellText(value).trim();
  if (!text) return { iso: null, text: "" };
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return { iso: isoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3])), text };
  }
  const md = text.match(/^(\d{1,2})[\/\-月](\d{1,2})(.*)$/);
  if (md && md[3].trim() === "") {
    return { iso: isoDate(sheetYear, Number(md[1]), Number(md[2])), text };
  }
  return { iso: null, text };
}

function sheetYearMonth(name) {
  const match = name.trim().match(/^(\d{4})年\s*(\d{1,2})月/);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) };
}

function mergedValue(sheet, row, col) {
  const cell = sheet.getCell(row, col);
  if (cell.value != null && cell.value !== "") return cell.value;
  const merges = sheet.model.merges ?? [];
  for (const range of merges) {
    const [start, end] = range.split(":");
    if (!start || !end) continue;
    const startCell = sheet.getCell(start);
    const endCell = sheet.getCell(end);
    const minRow = Number(startCell.row);
    const maxRow = Number(endCell.row);
    const minCol = Number(startCell.col);
    const maxCol = Number(endCell.col);
    if (row >= minRow && row <= maxRow && col >= minCol && col <= maxCol) {
      return sheet.getCell(minRow, minCol).value;
    }
  }
  return cell.value;
}

function sourceKeyOf(row) {
  return `${row.file}:${row.sheet}:${row.row}`;
}

function fingerprintFor(row) {
  return [
    row.work_date ?? row.work_date_text,
    row.company_name,
    row.equipment_name,
    row.machine_number,
    row.category,
    row.work_content,
    row.workers,
    row.slip_number,
    sourceKeyOf(row),
  ].join("|");
}

async function parseWorkbook(filePath, fileName) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const rows = [];
  const pendingDates = [];
  for (const sheet of workbook.worksheets) {
    if (sheet.name === "ﾘｽﾄ" || sheet.name === "リスト") continue;
    const ym = sheetYearMonth(sheet.name);
    if (!ym) continue;
    let emptyStreak = 0;
    for (let rowNumber = 4; rowNumber <= 400; rowNumber += 1) {
      const raw = FIELD_KEYS.map((_, index) => cellDisplay(sheet.getCell(rowNumber, index + 1)));
      if (!raw.some((value) => value.trim() !== "")) {
        emptyStreak += 1;
        if (emptyStreak >= 20) break;
        continue;
      }
      emptyStreak = 0;
      const filled = FIELD_KEYS.map((_, index) => {
        const col = index + 1;
        if (col >= 10) {
          const merged = mergedValue(sheet, rowNumber, col);
          const own = sheet.getCell(rowNumber, col);
          if (own.value != null && own.value !== "") return cellDisplay(own);
          return cellText(merged);
        }
        return cellDisplay(sheet.getCell(rowNumber, col));
      });
      const parsedDate = parseWorkDate(sheet.getCell(rowNumber, 1).value, ym.year);
      const item = {
        file: fileName,
        sheet: sheet.name,
        row: rowNumber,
        work_date: parsedDate.iso,
        work_date_text: filled[0] || parsedDate.text,
        company_name: filled[1],
        equipment_name: filled[2],
        machine_number: filled[3],
        category: filled[4],
        work_content: filled[5],
        work_hours: filled[6],
        customer_contact: filled[7],
        workers: filled[8],
        report_status: filled[9],
        spass_status: filled[10],
        slip_number: filled[11],
        notes: filled[12],
        pending_date: !parsedDate.iso,
        source_month: `${ym.year}-${pad(ym.month)}`,
      };
      if (!item.work_date) {
        pendingDates.push(item);
        continue;
      }
      if (item.work_date < EXCEL_OFFICIAL_FROM || item.work_date > EXCEL_OFFICIAL_TO) continue;
      rows.push(item);
    }
  }
  return { rows, pendingDates };
}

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
  const host = parsed.hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`隔離DB以外へは接続しません: ${url}`);
  }
  if (url.includes("supabase.co") || url.includes("qpnbgxglazsrovsgemqi")) {
    throw new Error("本番Supabaseへは接続しません。");
  }
}

function findExcelFiles() {
  const names = fs.readdirSync(DOWNLOADS).filter((name) => {
    if (!name.endsWith(".xlsx") || name.startsWith("~$")) return false;
    return name.includes("サービス実績一覧") || name.includes("サービス実績一覧");
  });
  const older = names.find((name) => name.includes("2025年6月"));
  const newer = names.find((name) => name.includes("2026年3月"));
  if (!older || !newer) {
    throw new Error(`Excel 2冊が見つかりません: ${names.join(", ")}`);
  }
  return [
    { name: older, path: path.join(DOWNLOADS, older) },
    { name: newer, path: path.join(DOWNLOADS, newer) },
  ];
}

function payloadOf(row, batchId) {
  return {
    source_kind: "import",
    work_date: row.work_date,
    customer_name: "",
    site_name: row.company_name,
    company_name: row.company_name,
    equipment_name: row.equipment_name,
    machine_number: row.machine_number,
    category: row.category,
    category_manual: Boolean(row.category),
    work_content: row.work_content,
    work_hours: row.work_hours,
    customer_contact: row.customer_contact,
    workers: row.workers,
    report_status: row.report_status,
    spass_status: row.spass_status,
    slip_number: row.slip_number,
    notes: row.notes,
    unit_index: 1,
    record_status: "active",
    import_batch_id: batchId,
    source_file: row.file,
    source_sheet: row.sheet,
    source_row: row.row,
    row_fingerprint: fingerprintFor(row),
    import_locked: true,
    work_date_text: row.work_date_text,
    source_month: row.source_month,
  };
}

function fieldMismatches(excel, db) {
  const pairs = [
    ["work_date", excel.work_date, db.work_date],
    ["work_date_text", excel.work_date_text, db.work_date_text],
    ["company_name", excel.company_name, db.company_name],
    ["equipment_name", excel.equipment_name, db.equipment_name],
    ["machine_number", excel.machine_number, db.machine_number],
    ["category", excel.category, db.category],
    ["work_content", excel.work_content, db.work_content],
    ["work_hours", excel.work_hours, db.work_hours],
    ["customer_contact", excel.customer_contact, db.customer_contact],
    ["workers", excel.workers, db.workers],
    ["report_status", excel.report_status, db.report_status],
    ["spass_status", excel.spass_status, db.spass_status],
    ["slip_number", excel.slip_number, db.slip_number],
    ["notes", excel.notes, db.notes],
  ];
  return pairs.filter(([, left, right]) => String(left ?? "") !== String(right ?? "")).map(([key]) => key);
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
        .select("schedule_id,equipment_name,inspection_type,member_ids")
        .in("schedule_id", ids)
    : { data: [], error: null };
  if (units.error) throw new Error(units.error.message);
  const assignments = ids.length
    ? await supabase.from("schedule_assignments").select("schedule_id,member_id").in("schedule_id", ids)
    : { data: [], error: null };
  if (assignments.error) throw new Error(assignments.error.message);
  const memberIds = [
    ...new Set(
      [
        ...(assignments.data ?? []).map((row) => row.member_id),
        ...(units.data ?? []).flatMap((unit) => (Array.isArray(unit.member_ids) ? unit.member_ids : [])),
      ].filter(Boolean)
    ),
  ];
  const members = memberIds.length
    ? await supabase.from("schedule_members").select("id,name").in("id", memberIds)
    : { data: [], error: null };
  if (members.error) throw new Error(members.error.message);
  const memberName = new Map((members.data ?? []).map((row) => [row.id, row.name]));
  const commonBySchedule = new Map();
  for (const row of assignments.data ?? []) {
    const list = commonBySchedule.get(row.schedule_id) ?? [];
    list.push(row.member_id);
    commonBySchedule.set(row.schedule_id, list);
  }
  const namesOf = (idsForUnit) => idsForUnit.map((id) => memberName.get(id) ?? "").filter(Boolean).join("、");
  const bySchedule = new Map((visits.data ?? []).map((row) => [row.id, row]));
  const visitUnits = (units.data ?? []).flatMap((unit) => {
    const schedule = bySchedule.get(unit.schedule_id);
    if (!schedule) return [];
    const unitMembers = Array.isArray(unit.member_ids) ? unit.member_ids.filter(Boolean) : [];
    return [
      {
        id: schedule.id,
        kind: "visit",
        work_date: schedule.schedule_date,
        site_name: schedule.site_name ?? "",
        customer_name: schedule.customer_name ?? "",
        equipment_name: unit.equipment_name ?? "",
        inspection_type: unit.inspection_type ?? "",
        workers: namesOf(unitMembers.length > 0 ? unitMembers : commonBySchedule.get(schedule.id) ?? []),
      },
    ];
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
        work_date: workDate,
        site_name: row.site_name ?? "",
        customer_name: row.customer_name ?? "",
        equipment_name: row.equipment_name ?? "",
        inspection_type: row.inspection_type ?? "",
        workers: "",
      };
    })
    .filter((row) => row.work_date >= OVERLAP_FROM && row.work_date <= OVERLAP_TO);
  return [...visitUnits, ...emergencyUnits];
}

function buildOverlap(excelRows, webUnits) {
  const overlapExcel = excelRows.filter(
    (row) => row.work_date && row.work_date >= OVERLAP_FROM && row.work_date <= OVERLAP_TO
  );
  const usedWeb = new Set();
  const usedExcel = new Set();
  const auto = [];
  const review = [];
  for (const excel of overlapExcel) {
    const candidates = webUnits.filter(
      (web) =>
        web.work_date === excel.work_date &&
        !usedWeb.has(`${web.kind}:${web.id}:${web.equipment_name}:${web.inspection_type}`)
    );
    const scored = candidates
      .map((web) => {
        const company =
          similarCompany(excel.company_name, web.site_name) || similarCompany(excel.company_name, web.customer_name);
        const equip = similarEquip(excel.equipment_name, web.equipment_name);
        return { web, company, equip, score: (company ? 2 : 0) + (equip ? 2 : 0) };
      })
      .filter((item) => item.score >= 2)
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best) continue;
    const key = `${best.web.kind}:${best.web.id}:${best.web.equipment_name}:${best.web.inspection_type}`;
    usedWeb.add(key);
    usedExcel.add(sourceKeyOf(excel));
    const item = {
      excel: sourceKeyOf(excel),
      work_date: excel.work_date,
      company_name: excel.company_name,
      equipment_name: excel.equipment_name,
      work_content: excel.work_content,
      workers: excel.workers,
      web_kind: best.web.kind,
      web_id: best.web.id,
      web_company: best.web.site_name || best.web.customer_name,
      web_equipment: best.web.equipment_name,
      web_content: best.web.inspection_type,
      web_workers: best.web.workers,
    };
    if (best.company && best.equip) auto.push(item);
    else review.push(item);
  }
  return {
    excelOverlapCount: overlapExcel.length,
    webUnitCount: webUnits.length,
    autoMatchCount: auto.length,
    reviewMatchCount: review.length,
    excelOnly: overlapExcel.filter((row) => !usedExcel.has(sourceKeyOf(row))).map((row) => ({
      key: sourceKeyOf(row),
      work_date: row.work_date,
      company_name: row.company_name,
      equipment_name: row.equipment_name,
    })),
    webOnly: webUnits
      .filter((web) => !usedWeb.has(`${web.kind}:${web.id}:${web.equipment_name}:${web.inspection_type}`))
      .map((web) => ({
        kind: web.kind,
        id: web.id,
        work_date: web.work_date,
        company_name: web.site_name || web.customer_name,
        equipment_name: web.equipment_name,
      })),
    auto,
    review,
  };
}

async function main() {
  assertIsolated(ISOLATED_URL);
  const key = fs.readFileSync(KEY_FILE, "utf8").trim();
  const supabase = createClient(ISOLATED_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const files = findExcelFiles();
  const dated = [];
  const pending = [];
  for (const file of files) {
    const parsed = await parseWorkbook(file.path, file.name);
    dated.push(...parsed.rows);
    pending.push(...parsed.pendingDates);
  }
  const all = [...dated, ...pending];
  const keys = new Set(all.map(sourceKeyOf));
  if (keys.size !== all.length) {
    throw new Error("出典キーが重複しています。移行を中止します。");
  }

  const existing = await supabase
    .from("service_records")
    .select("id,source_file,source_sheet,source_row,source_kind")
    .eq("source_kind", "import");
  if (existing.error) throw new Error(existing.error.message);
  const existingKeys = new Set(
    (existing.data ?? []).map((row) => `${row.source_file}:${row.source_sheet}:${row.source_row}`)
  );
  const toInsert = all.filter((row) => !existingKeys.has(sourceKeyOf(row)));

  const webUnits = await loadWebUnits(supabase);
  const overlap = buildOverlap(dated, webUnits);

  const summary = {
    execute: EXECUTE,
    files: files.map((file) => file.name),
    dated: dated.length,
    pending: pending.length,
    existingImport: existingKeys.size,
    toInsert: toInsert.length,
    pendingDates: pending.map((row) => ({
      file: row.file,
      sheet: row.sheet,
      row: row.row,
      work_date_text: row.work_date_text,
      company_name: row.company_name,
      source_month: row.source_month,
    })),
    overlap: {
      excelOverlapCount: overlap.excelOverlapCount,
      webUnitCount: overlap.webUnitCount,
      autoMatchCount: overlap.autoMatchCount,
      reviewMatchCount: overlap.reviewMatchCount,
      excelOnlyCount: overlap.excelOnly.length,
      webOnlyCount: overlap.webOnly.length,
    },
  };

  const saved = await supabase
    .from("service_records")
    .select(
      "id,work_date,work_date_text,company_name,equipment_name,machine_number,category,work_content,work_hours,customer_contact,workers,report_status,spass_status,slip_number,notes,source_file,source_sheet,source_row,source_month,import_locked"
    )
    .eq("source_kind", "import")
    .eq("import_locked", true);
  if (saved.error) throw new Error(saved.error.message);
  const byKey = new Map(
    (saved.data ?? []).map((row) => [`${row.source_file}:${row.source_sheet}:${row.source_row}`, row])
  );
  const missing = [];
  const mismatches = [];
  for (const row of all) {
    const db = byKey.get(sourceKeyOf(row));
    if (!db) {
      missing.push(sourceKeyOf(row));
      continue;
    }
    const fields = fieldMismatches(row, db);
    if (fields.length) mismatches.push({ key: sourceKeyOf(row), fields });
  }
  const datedSaved = (saved.data ?? []).filter((row) => row.work_date);
  const pendingSaved = (saved.data ?? []).filter((row) => !row.work_date);

  if (!EXECUTE) {
    console.log(
      JSON.stringify(
        {
          ...summary,
          savedImport: (saved.data ?? []).length,
          savedDated: datedSaved.length,
          savedPending: pendingSaved.length,
          missing,
          mismatches,
          overlapDetail: overlap,
        },
        null,
        2
      )
    );
    if (missing.length || mismatches.length) process.exitCode = 1;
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

  const savedAfter = await supabase
    .from("service_records")
    .select(
      "id,work_date,work_date_text,company_name,equipment_name,machine_number,category,work_content,work_hours,customer_contact,workers,report_status,spass_status,slip_number,notes,source_file,source_sheet,source_row,source_month,import_locked"
    )
    .eq("source_kind", "import")
    .eq("import_locked", true);
  if (savedAfter.error) throw new Error(savedAfter.error.message);
  const byKeyAfter = new Map(
    (savedAfter.data ?? []).map((row) => [`${row.source_file}:${row.source_sheet}:${row.source_row}`, row])
  );

  const missingAfter = [];
  const mismatchesAfter = [];
  for (const row of all) {
    const db = byKeyAfter.get(sourceKeyOf(row));
    if (!db) {
      missingAfter.push(sourceKeyOf(row));
      continue;
    }
    const fields = fieldMismatches(row, db);
    if (fields.length) mismatchesAfter.push({ key: sourceKeyOf(row), fields });
  }

  const datedSavedAfter = (savedAfter.data ?? []).filter((row) => row.work_date);
  const pendingSavedAfter = (savedAfter.data ?? []).filter((row) => !row.work_date);
  const visitKept = await supabase
    .from("service_records")
    .select("id", { count: "exact", head: true })
    .in("source_kind", ["visit", "emergency"]);
  if (visitKept.error) throw new Error(visitKept.error.message);

  const result = {
    ...summary,
    inserted: toInsert.length,
    savedImport: (savedAfter.data ?? []).length,
    savedDated: datedSavedAfter.length,
    savedPending: pendingSavedAfter.length,
    missing: missingAfter,
    mismatches: mismatchesAfter,
    visitEmergencyKept: visitKept.count,
    overlapDetailPath: "/tmp/zaiko-excel-overlap-report.json",
  };
  fs.writeFileSync("/tmp/zaiko-excel-overlap-report.json", JSON.stringify(overlap, null, 2));
  fs.writeFileSync("/tmp/zaiko-excel-migrate-result.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (
    missingAfter.length ||
    mismatchesAfter.length ||
    datedSavedAfter.length !== 1997 ||
    pendingSavedAfter.length !== 9
  ) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
