import { bffDbError, bffGuard, bffJson, isYearMonth } from "@/lib/bff/guard";
import { SERVICE_RECORDS_MISSING_MESSAGE } from "@/lib/service-records/constants";
import { loadServiceRecordsForMonth } from "@/lib/service-records/record-select";

function monthRange(yearMonth: string): { from: string; to: string } {
  const [year, month] = yearMonth.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    from: `${yearMonth}-01`,
    to: `${year}-${pad(month)}-${pad(last)}`,
  };
}

export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const month = url.searchParams.get("month") ?? "";
  if (!isYearMonth(month)) {
    return bffJson({ error: "年月を確認してください。" }, 400);
  }
  const range = monthRange(month);
  const { data, error } = await loadServiceRecordsForMonth(guard.supabase, month, range);

  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205" || error.message.includes("does not exist")) {
      return bffJson({ error: SERVICE_RECORDS_MISSING_MESSAGE, missing: true, data: [] }, 503);
    }
    return bffDbError(error);
  }

  let canEdit = true;
  try {
    const { resolveScheduleDisplayDevice } = await import("@/lib/device-auth/api-guard");
    if (await resolveScheduleDisplayDevice(request)) canEdit = false;
  } catch {
    canEdit = true;
  }

  return bffJson({ data, canEdit });
}
