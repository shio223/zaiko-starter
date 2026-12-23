import { bffDbError, bffGuard, isYearMonth } from "@/lib/bff/guard";
import { NextResponse } from "next/server";
import { serviceRecordsToCsv, serviceRecordsToExcelXml } from "@/lib/service-records/export";
import { loadServiceRecordsForMonth } from "@/lib/service-records/record-select";

function monthRange(yearMonth: string): { from: string; to: string } {
  const [year, month] = yearMonth.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const pad = (value: number) => String(value).padStart(2, "0");
  return { from: `${yearMonth}-01`, to: `${year}-${pad(month)}-${pad(last)}` };
}

export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const url = new URL(request.url);
  const month = url.searchParams.get("month") ?? "";
  const format = url.searchParams.get("format") === "xlsx" ? "xlsx" : "csv";
  if (!isYearMonth(month)) {
    return NextResponse.json({ error: "年月を確認してください。" }, { status: 400 });
  }
  const range = monthRange(month);
  const { data, error } = await loadServiceRecordsForMonth(guard.supabase, month, range);
  if (error) return bffDbError(error);
  const rows = data.filter((row) => row.record_status === "active");
  if (format === "xlsx") {
    return new NextResponse(serviceRecordsToExcelXml(rows), {
      headers: {
        "Content-Type": "application/vnd.ms-excel; charset=utf-8",
        "Content-Disposition": `attachment; filename="service-records-${month}.xls"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return new NextResponse(serviceRecordsToCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="service-records-${month}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
