import type { SupabaseClient } from "@supabase/supabase-js";
import { bffDbError, bffGuard, bffJson, isUuid } from "@/lib/bff/guard";
import {
  companyNameOfSchedule,
  liveUnitMatchesMember,
  matchesCompanyQuery,
  namesOfMembers,
  parseSearchPage,
  parseSearchPageSize,
  unitWorkerIds,
  workersMatchMember,
  type CalendarSearchHit,
} from "@/lib/schedule/calendar-search";
import { expandUndatedCalendarDays } from "@/lib/service-records/past-calendar";
import { PAST_CALENDAR_FROM, PAST_CALENDAR_TO } from "@/lib/service-records/windows";
import type { ScheduleMember } from "@/lib/types/schedule";
import { todayDateKey } from "@/lib/utils/schedule-date";

const LIVE_SELECT =
  "id,schedule_date,entry_type,customer_name,site_name,case_owner,deleted_at,schedule_assignments(member_id)";
const UNIT_SELECT =
  "schedule_id,unit_index,equipment_name,machine_number,facility_name,inspection_type,member_ids,machine_key,moved_at";
const EXCEL_SELECT =
  "id,work_date,work_date_text,source_month,company_name,equipment_name,machine_number,facility_name,work_content,workers,record_status,source_kind";

type LiveScheduleRow = {
  id: string;
  schedule_date: string;
  entry_type: string;
  customer_name: string | null;
  site_name: string | null;
  case_owner?: string | null;
  deleted_at?: string | null;
  schedule_assignments?: Array<{ member_id: string }> | null;
};

type UnitRow = {
  schedule_id: string;
  unit_index: number;
  equipment_name: string | null;
  machine_number?: string | null;
  facility_name?: string | null;
  inspection_type: string | null;
  member_ids?: string[] | null;
  machine_key?: string | null;
  moved_at?: string | null;
  deleted_at?: string | null;
};

type ExcelRow = {
  id: string;
  work_date: string | null;
  work_date_text?: string | null;
  source_month?: string | null;
  company_name: string | null;
  equipment_name: string | null;
  machine_number?: string | null;
  facility_name?: string | null;
  work_content: string | null;
  workers: string | null;
};

type ExcelHitRow = ExcelRow & { work_date: string };

async function loadMembers(supabase: SupabaseClient) {
  const { data, error } = await supabase
    .from("schedule_members")
    .select("id,name,display_order,is_active,created_at,updated_at")
    .order("display_order", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as ScheduleMember[];
}

async function loadLiveSchedules(supabase: SupabaseClient, today: string): Promise<LiveScheduleRow[]> {
  const rows: LiveScheduleRow[] = [];
  const pageSize = 500;
  for (let from = 0; from < 8000; from += pageSize) {
    const first = await supabase
      .from("schedules")
      .select(LIVE_SELECT)
      .eq("entry_type", "visit")
      .gt("schedule_date", PAST_CALENDAR_TO)
      .lte("schedule_date", today)
      .is("deleted_at", null)
      .order("schedule_date", { ascending: false })
      .range(from, from + pageSize - 1);
    let data: unknown = first.data;
    let error = first.error;
    if (error && /deleted_at/.test(error.message ?? "")) {
      const fallback = await supabase
        .from("schedules")
        .select("id,schedule_date,entry_type,customer_name,site_name,case_owner,schedule_assignments(member_id)")
        .eq("entry_type", "visit")
        .gt("schedule_date", PAST_CALENDAR_TO)
        .lte("schedule_date", today)
        .order("schedule_date", { ascending: false })
        .range(from, from + pageSize - 1);
      data = fallback.data;
      error = fallback.error;
    }
    if (error && /case_owner/.test(error.message ?? "")) {
      const fallback = await supabase
        .from("schedules")
        .select("id,schedule_date,entry_type,customer_name,site_name,deleted_at,schedule_assignments(member_id)")
        .eq("entry_type", "visit")
        .gt("schedule_date", PAST_CALENDAR_TO)
        .lte("schedule_date", today)
        .is("deleted_at", null)
        .order("schedule_date", { ascending: false })
        .range(from, from + pageSize - 1);
      data = fallback.data;
      error = fallback.error;
    }
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as LiveScheduleRow[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return rows.filter((row) => !row.deleted_at && row.schedule_date <= today);
}

async function loadUnits(supabase: SupabaseClient, scheduleIds: string[]): Promise<UnitRow[]> {
  const rows: UnitRow[] = [];
  for (let i = 0; i < scheduleIds.length; i += 100) {
    const ids = scheduleIds.slice(i, i + 100);
    const withDeleted = await supabase
      .from("schedule_equipment_units")
      .select(`${UNIT_SELECT},deleted_at`)
      .in("schedule_id", ids)
      .is("moved_at", null)
      .order("unit_index", { ascending: true });
    const query = withDeleted.error
      ? await supabase
          .from("schedule_equipment_units")
          .select(UNIT_SELECT)
          .in("schedule_id", ids)
          .is("moved_at", null)
          .order("unit_index", { ascending: true })
      : withDeleted;
    let data: unknown = query.data;
    let error = query.error;
    if (error && /moved_at/.test(error.message ?? "")) {
      const fallback = await supabase
        .from("schedule_equipment_units")
        .select(
          "schedule_id,unit_index,equipment_name,machine_number,facility_name,inspection_type,member_ids,machine_key"
        )
        .in("schedule_id", ids)
        .order("unit_index", { ascending: true });
      data = fallback.data;
      error = fallback.error;
    }
    if (error && /facility_name/.test(error.message ?? "")) {
      const fallback = await supabase
        .from("schedule_equipment_units")
        .select("schedule_id,unit_index,equipment_name,machine_number,inspection_type,member_ids,machine_key,moved_at")
        .in("schedule_id", ids)
        .is("moved_at", null)
        .order("unit_index", { ascending: true });
      data = fallback.data;
      error = fallback.error;
    }
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as UnitRow[]));
  }
  return rows.filter((row) => !row.moved_at);
}

async function loadExcelRows(supabase: SupabaseClient): Promise<ExcelHitRow[]> {
  const dated: ExcelRow[] = [];
  const pageSize = 500;
  for (let from = 0; from < 8000; from += pageSize) {
    const first = await supabase
      .from("service_records")
      .select(EXCEL_SELECT)
      .eq("source_kind", "import")
      .eq("record_status", "active")
      .gte("work_date", PAST_CALENDAR_FROM)
      .lte("work_date", PAST_CALENDAR_TO)
      .order("work_date", { ascending: false })
      .range(from, from + pageSize - 1);
    let data: unknown = first.data;
    let error = first.error;
    if (error && /facility_name|machine_number|work_date_text|source_month/.test(error.message ?? "")) {
      const fallback = await supabase
        .from("service_records")
        .select("id,work_date,company_name,equipment_name,work_content,workers,record_status,source_kind")
        .eq("source_kind", "import")
        .eq("record_status", "active")
        .gte("work_date", PAST_CALENDAR_FROM)
        .lte("work_date", PAST_CALENDAR_TO)
        .order("work_date", { ascending: false })
        .range(from, from + pageSize - 1);
      data = fallback.data;
      error = fallback.error;
    }
    if (error) {
      if (error.code === "42P01" || error.code === "PGRST205") return [];
      throw new Error(error.message);
    }
    const batch = (data ?? []) as ExcelRow[];
    dated.push(...batch.filter((row) => row.work_date));
    if (batch.length < pageSize) break;
  }

  const undated = await supabase
    .from("service_records")
    .select(EXCEL_SELECT)
    .eq("source_kind", "import")
    .eq("record_status", "active")
    .is("work_date", null);
  const undatedRows =
    undated.error && /work_date_text|source_month|facility_name|machine_number/.test(undated.error.message ?? "")
      ? []
      : ((undated.data ?? []) as ExcelRow[]);
  if (undated.error && undatedRows.length === 0 && undated.error.code !== "42P01" && undated.error.code !== "PGRST205") {
    if (!/work_date_text|source_month|facility_name|machine_number/.test(undated.error.message ?? "")) {
      throw new Error(undated.error.message);
    }
  }

  const hits: ExcelHitRow[] = dated
    .filter((row): row is ExcelHitRow => Boolean(row.work_date))
    .map((row) => ({ ...row, work_date: row.work_date as string }));
  for (const row of undatedRows) {
    const days = expandUndatedCalendarDays(row.work_date_text ?? "", row.source_month ?? "");
    if (!days) continue;
    for (const day of days) {
      if (day < PAST_CALENDAR_FROM || day > PAST_CALENDAR_TO) continue;
      hits.push({ ...row, work_date: day });
    }
  }
  return hits;
}

export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const company = (url.searchParams.get("company") ?? "").trim();
  const memberId = (url.searchParams.get("member_id") ?? "").trim();
  const memberName = (url.searchParams.get("member_name") ?? "").trim();
  const page = parseSearchPage(url.searchParams.get("page"));
  const pageSize = parseSearchPageSize(url.searchParams.get("page_size"));
  if (!company && !memberId && !memberName) {
    return bffJson({ error: "会社名または担当者を指定してください。" }, 400);
  }
  if (memberId && !isUuid(memberId)) {
    return bffJson({ error: "担当者を確認してください。" }, 400);
  }

  try {
    const members = await loadMembers(guard.supabase);
    const memberFromId = memberId ? members.find((item) => item.id === memberId) : null;
    if (memberId && !memberFromId) {
      return bffJson({ error: "担当者が見つかりません。" }, 400);
    }
    const member = memberFromId
      ? memberFromId
      : memberName
        ? ({ id: "", name: memberName } as ScheduleMember)
        : null;

    const today = todayDateKey();
    const liveSchedules = await loadLiveSchedules(guard.supabase, today);
    const units = await loadUnits(
      guard.supabase,
      liveSchedules.map((row) => row.id)
    );
    const unitsBySchedule = new Map<string, UnitRow[]>();
    for (const unit of units) {
      const list = unitsBySchedule.get(unit.schedule_id) ?? [];
      list.push(unit);
      unitsBySchedule.set(unit.schedule_id, list);
    }

    const hits: CalendarSearchHit[] = [];
    for (const schedule of liveSchedules) {
      if (!matchesCompanyQuery(company, [schedule.customer_name, schedule.site_name])) continue;
      const scheduleMemberIds = (schedule.schedule_assignments ?? []).map((item) => item.member_id);
      const scheduleUnits = unitsBySchedule.get(schedule.id) ?? [];
      const liveUnits = scheduleUnits.filter((unit) => !unit.deleted_at);
      if (scheduleUnits.length > 0 && liveUnits.length === 0) continue;
      const unitRows =
        liveUnits.length > 0
          ? liveUnits
          : [
              {
                schedule_id: schedule.id,
                unit_index: 1,
                equipment_name: "",
                inspection_type: "",
                member_ids: [],
              } satisfies UnitRow,
            ];
      for (const unit of unitRows) {
        if (
          member &&
          !liveUnitMatchesMember({
            memberId: member.id,
            memberName: member.name,
            caseOwner: schedule.case_owner,
            unitMemberIds: unit.member_ids,
            scheduleMemberIds,
          })
        ) {
          continue;
        }
        const workerIds = unitWorkerIds(unit.member_ids, scheduleMemberIds);
        hits.push({
          key: `live:${schedule.id}:${unit.machine_key ?? unit.unit_index}`,
          open_id: schedule.id,
          work_date: schedule.schedule_date,
          company_name: companyNameOfSchedule(schedule.site_name ?? "", schedule.customer_name ?? ""),
          facility_name: String(unit.facility_name ?? "").trim(),
          equipment_name: String(unit.equipment_name ?? "").trim(),
          machine_number: String(unit.machine_number ?? "").trim(),
          work_content: String(unit.inspection_type ?? "").trim(),
          workers: namesOfMembers(members, workerIds),
          case_owner: String(schedule.case_owner ?? "").trim(),
          source: "live",
        });
      }
    }

    const excelRows = await loadExcelRows(guard.supabase);
    for (const row of excelRows) {
      if (!row.work_date) continue;
      if (row.work_date > today) continue;
      if (!matchesCompanyQuery(company, [row.company_name])) continue;
      if (member && !workersMatchMember(row.workers ?? "", member.name)) continue;
      hits.push({
        key: `excel:${row.id}:${row.work_date}`,
        open_id: `past-record:${row.id}`,
        work_date: row.work_date,
        company_name: String(row.company_name ?? "").trim(),
        facility_name: String(row.facility_name ?? "").trim(),
        equipment_name: String(row.equipment_name ?? "").trim(),
        machine_number: String(row.machine_number ?? "").trim(),
        work_content: String(row.work_content ?? "").trim(),
        workers: String(row.workers ?? "").trim(),
        case_owner: "",
        source: "excel",
      });
    }

    hits.sort((a, b) => {
      if (a.work_date !== b.work_date) return a.work_date < b.work_date ? 1 : -1;
      return a.key.localeCompare(b.key);
    });

    const start = (page - 1) * pageSize;
    const pageHits = hits.slice(start, start + pageSize);
    return bffJson({
      data: pageHits,
      page,
      page_size: pageSize,
      total: hits.length,
      has_more: start + pageHits.length < hits.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "検索できませんでした。";
    return bffDbError({ message });
  }
}
