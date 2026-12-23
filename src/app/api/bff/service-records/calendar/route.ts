import { bffDbError, bffGuard, bffJson, isIsoDate } from "@/lib/bff/guard";
import { serviceRecordsToPastTickets } from "@/lib/service-records/past-calendar";
import type { ServiceRecord } from "@/lib/service-records/types";
import {
  PAST_CALENDAR_FROM,
  PAST_CALENDAR_TO,
  rangeOverlapsPastCalendar,
} from "@/lib/service-records/windows";

const CALENDAR_SELECT =
  "id,work_date,work_date_text,source_month,source_sheet,company_name,equipment_name,category,work_content,workers,unit_index,record_status,source_row";

export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const fromDate = url.searchParams.get("from") ?? "";
  const toDate = url.searchParams.get("to") ?? "";
  if (!isIsoDate(fromDate) || !isIsoDate(toDate)) {
    return bffJson({ error: "from / to が必要です。" }, 400);
  }
  if (!rangeOverlapsPastCalendar(fromDate, toDate)) {
    return bffJson({ data: [], ready: true });
  }

  const from = fromDate < PAST_CALENDAR_FROM ? PAST_CALENDAR_FROM : fromDate;
  const to = toDate > PAST_CALENDAR_TO ? PAST_CALENDAR_TO : toDate;
  const dated = await guard.supabase
    .from("service_records")
    .select(CALENDAR_SELECT)
    .eq("source_kind", "import")
    .eq("record_status", "active")
    .gte("work_date", from)
    .lte("work_date", to)
    .order("work_date", { ascending: true })
    .order("unit_index", { ascending: true });

  if (dated.error) {
    if (dated.error.code === "42P01" || dated.error.code === "PGRST205" || dated.error.message.includes("does not exist")) {
      return bffJson({ data: [], ready: false });
    }
    return bffDbError(dated.error);
  }

  const months = new Set<string>();
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    months.add(`${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, "0")}`);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  const undated = await guard.supabase
    .from("service_records")
    .select(CALENDAR_SELECT)
    .eq("source_kind", "import")
    .eq("record_status", "active")
    .is("work_date", null)
    .in("source_month", [...months]);
  if (undated.error && !/work_date_text|source_month/.test(undated.error.message ?? "")) {
    return bffDbError(undated.error);
  }

  const rows = [...((dated.data ?? []) as ServiceRecord[]), ...(((undated.data ?? []) as ServiceRecord[]) ?? [])];
  return bffJson({ data: serviceRecordsToPastTickets(rows), ready: true });
}
