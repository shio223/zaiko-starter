import ExcelJS from "exceljs";
import { EXCEL_OFFICIAL_FROM, EXCEL_OFFICIAL_TO } from "@/lib/service-records/windows";

export type ExcelServiceRow = {
  file: string;
  sheet: string;
  row: number;
  work_date: string | null;
  work_date_text: string;
  company_name: string;
  equipment_name: string;
  machine_number: string;
  category: string;
  work_content: string;
  work_hours: string;
  customer_contact: string;
  workers: string;
  report_status: string;
  spass_status: string;
  slip_number: string;
  notes: string;
  pending_date: boolean;
  source_month: string;
};

export type ExcelParseResult = {
  files: { name: string; sheets: string[] }[];
  rows: ExcelServiceRow[];
  pendingDates: ExcelServiceRow[];
  skippedBlank: number;
};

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
] as const;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function isoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const utc = Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000;
  const date = new Date(utc);
  return isoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) {
    return isoDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate()) ?? "";
  }
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join("");
    }
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("formula" in value) return "";
  }
  return String(value);
}

function cellDisplay(cell: ExcelJS.Cell): string {
  if (cell.value instanceof Date) return cellText(cell.value);
  const text = typeof cell.text === "string" ? cell.text : "";
  if (text !== "") return text;
  return cellText(cell.value);
}

function parseWorkDate(value: ExcelJS.CellValue, sheetYear: number, sheetMonth: number): {
  iso: string | null;
  text: string;
} {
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
  void sheetMonth;
  return { iso: null, text };
}

function sheetYearMonth(name: string): { year: number; month: number } | null {
  const match = name.trim().match(/^(\d{4})年\s*(\d{1,2})月/);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) };
}

function mergedValue(
  sheet: ExcelJS.Worksheet,
  row: number,
  col: number
): ExcelJS.CellValue {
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

function rowHasData(values: string[]): boolean {
  return values.some((value) => value.trim() !== "");
}

export async function parseServiceRecordWorkbook(
  buffer: Buffer | ArrayBuffer | Uint8Array,
  fileName: string
): Promise<ExcelParseResult> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as ExcelJS.Buffer);
  const rows: ExcelServiceRow[] = [];
  const pendingDates: ExcelServiceRow[] = [];
  let skippedBlank = 0;
  const sheets: string[] = [];

  for (const sheet of workbook.worksheets) {
    sheets.push(sheet.name);
    if (sheet.name === "ﾘｽﾄ" || sheet.name === "リスト") continue;
    const ym = sheetYearMonth(sheet.name);
    if (!ym) continue;

    let emptyStreak = 0;
    for (let rowNumber = 4; rowNumber <= 400; rowNumber += 1) {
      const raw = FIELD_KEYS.map((_, index) => cellDisplay(sheet.getCell(rowNumber, index + 1)));
      if (!rowHasData(raw)) {
        emptyStreak += 1;
        skippedBlank += 1;
        if (emptyStreak >= 20) break;
        continue;
      }
      emptyStreak = 0;

      const filled = FIELD_KEYS.map((_, index) => {
        const col = index + 1;
        // 結合の補完は報告書・S-Pass・伝票番号・備考だけ
        if (col >= 10) {
          const merged = mergedValue(sheet, rowNumber, col);
          const own = sheet.getCell(rowNumber, col);
          if (own.value != null && own.value !== "") return cellDisplay(own);
          return cellText(merged);
        }
        return cellDisplay(sheet.getCell(rowNumber, col));
      });

      const dateCell = sheet.getCell(rowNumber, 1).value;
      const parsedDate = parseWorkDate(dateCell, ym.year, ym.month);
      const item: ExcelServiceRow = {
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
      if (item.work_date < EXCEL_OFFICIAL_FROM || item.work_date > EXCEL_OFFICIAL_TO) {
        continue;
      }
      rows.push(item);
    }
  }

  return {
    files: [{ name: fileName, sheets }],
    rows,
    pendingDates,
    skippedBlank,
  };
}

export function sourceKeyOf(row: ExcelServiceRow): string {
  return `${row.file}:${row.sheet}:${row.row}`;
}

export function fingerprintFor(row: ExcelServiceRow): string {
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
