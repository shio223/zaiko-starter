import ExcelJS from "exceljs";
import fs from "node:fs";
import path from "node:path";

export const EXCEL_OFFICIAL_FROM = "2025-06-01";
export const EXCEL_OFFICIAL_TO = "2026-12-23";
export const OVERLAP_FROM = "2026-11-30";
export const OVERLAP_TO = "2026-12-23";
export const SYNC_FROM = "2026-12-24";
export const EXPECTED_DATED = 1997;
export const EXPECTED_PENDING = 9;
export const EXPECTED_IMPORT = 2006;

const DOWNLOADS = process.env.ZAIKO_EXCEL_DIR || "/Users/shiota/Downloads";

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

export function sourceKeyOf(row) {
  return `${row.file}:${row.sheet}:${row.row}`;
}

export function fingerprintFor(row) {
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

export function findExcelFiles() {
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

export async function loadOfficialExcelRows() {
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
  if (dated.length !== EXPECTED_DATED || pending.length !== EXPECTED_PENDING) {
    throw new Error(
      `Excel件数が想定と違います: dated=${dated.length} pending=${pending.length}`
    );
  }
  return { files, dated, pending, all };
}

export function payloadOf(row, batchId) {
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

export function fieldMismatches(excel, db) {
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
  return pairs
    .filter(([, left, right]) => String(left ?? "") !== String(right ?? ""))
    .map(([key]) => key);
}
