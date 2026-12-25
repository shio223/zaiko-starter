import { SERVICE_RECORD_COLUMNS } from "@/lib/service-records/constants";
import { displayWorkDate } from "@/lib/service-records/display";
import type { ServiceRecord } from "@/lib/service-records/types";

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function xmlCell(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cellValue(row: ServiceRecord, key: (typeof SERVICE_RECORD_COLUMNS)[number]["key"]): string {
  if (key === "work_date") return displayWorkDate(row);
  return String(row[key] ?? "");
}

export function serviceRecordsToCsv(rows: ServiceRecord[]): string {
  const header = SERVICE_RECORD_COLUMNS.map((col) => csvCell(col.label)).join(",");
  const body = rows.map((row) =>
    SERVICE_RECORD_COLUMNS.map((col) => csvCell(cellValue(row, col.key))).join(",")
  );
  return `\uFEFF${[header, ...body].join("\r\n")}`;
}

/** Excel が開ける SpreadsheetML。セル結合はせず、各行に作業日と会社名を入れる */
export function serviceRecordsToExcelXml(rows: ServiceRecord[]): string {
  const header = SERVICE_RECORD_COLUMNS.map(
    (col) => `<Cell><Data ss:Type="String">${xmlCell(col.label)}</Data></Cell>`
  ).join("");
  const body = rows
    .map((row) => {
      const cells = SERVICE_RECORD_COLUMNS.map((col) => {
        const mark = col.key === "slip_number" ? String(row.slip_mark ?? "") : "";
        const style =
          mark === "diagonal" ? ` ss:StyleID="slipDiagonal"` : mark === "yellow" ? ` ss:StyleID="slipYellow"` : "";
        const text = mark === "diagonal" ? "" : cellValue(row, col.key);
        return `<Cell${style}><Data ss:Type="String">${xmlCell(text)}</Data></Cell>`;
      }).join("");
      return `<Row>${cells}</Row>`;
    })
    .join("");
  return (
    `<?xml version="1.0"?>\n` +
    `<?mso-application progid="Excel.Sheet"?>\n` +
    `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" ` +
    `xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
    `<Styles>` +
    `<Style ss:ID="slipDiagonal"><Borders>` +
    `<Border ss:Position="DiagonalRight" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#000000"/>` +
    `</Borders></Style>` +
    `<Style ss:ID="slipYellow"><Interior ss:Color="#FFFF00" ss:Pattern="Solid"/></Style>` +
    `</Styles>` +
    `<Worksheet ss:Name="サービス実績"><Table>` +
    `<Row>${header}</Row>${body}</Table></Worksheet></Workbook>`
  );
}
