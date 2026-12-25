import { PAST_CALENDAR_FROM, PAST_CALENDAR_TO } from "@/lib/service-records/windows";
import type { ServiceRecord } from "@/lib/service-records/types";
import type { Schedule, ScheduleEntryType, ScheduleEquipmentUnit } from "@/lib/types/schedule";

function compact(value: string): string {
  return value.replace(/\u3000/g, " ").replace(/\s+/g, " ").trim();
}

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

function addDays(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** 複数日表記を日付一覧へ展開する。意味が取れないときは null。実績行は分割しない。 */
export function expandUndatedCalendarDays(
  text: string,
  sourceMonth: string
): string[] | null {
  const monthMatch = sourceMonth.match(/^(\d{4})-(\d{2})$/);
  if (!monthMatch) return null;
  const year = Number(monthMatch[1]);
  const sheetMonth = Number(monthMatch[2]);
  const normalized = text.normalize("NFKC").replace(/\s+/g, "");
  const match = normalized.match(/^(\d{1,2})\/(\d{1,2})(?:[・~〜\-](\d{1,2})(?:\/(\d{1,2}))?)?$/);
  if (!match) return null;
  const startMonth = Number(match[1]);
  const startDay = Number(match[2]);
  const endMonth = match[4] ? Number(match[3]) : startMonth;
  const endDay = match[4] ? Number(match[4]) : match[3] ? Number(match[3]) : startDay;
  if (!match[3]) return null;
  const start = isoDate(year, startMonth || sheetMonth, startDay);
  const end = isoDate(year, endMonth || sheetMonth, endDay);
  if (!start || !end || end < start) return null;
  const days: string[] = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
    days.push(cursor);
    if (days.length > 14) return null;
  }
  return days;
}

export function pastTicketEntryType(row: Pick<ServiceRecord, "company_name" | "work_content" | "category">): ScheduleEntryType {
  const hay = `${row.company_name} ${row.work_content} ${row.category}`;
  if (/研修|講習|受講|ｺｰｽ|コース/.test(hay)) return "training";
  if ((row.category === "その他" || row.category === "") && !row.company_name.trim()) return "other";
  return "visit";
}

export function pastTicketGroupKey(
  row: Pick<ServiceRecord, "work_date" | "company_name" | "workers" | "category" | "work_content">
): string {
  return [
    row.work_date,
    pastTicketEntryType(row),
    compact(row.company_name),
    compact(row.workers),
    row.category.trim(),
  ].join("|");
}

function emptySchedule(partial: Partial<Schedule> & Pick<Schedule, "id" | "schedule_date">): Schedule {
  return {
    entry_type: "visit",
    customer_name: "",
    site_name: "",
    equipment_name: "",
    inspection_type: "",
    equipment_name_2: "",
    inspection_type_2: "",
    equipment2_member_ids: [],
    equipment_units: [],
    start_time: null,
    end_time: null,
    notes: "",
    red_note: "",
    source_type: "manual",
    source_id: null,
    returned_at: null,
    is_factory_work: false,
    is_tentative: false,
    is_remaining: false,
    sales_completed: false,
    sales_none: false,
    series_id: null,
    series_start: null,
    series_end: null,
    series_index: null,
    series_length: null,
    case_owner: null,
    created_at: "",
    updated_at: "",
    member_ids: [],
    display_only: true,
    ...partial,
  };
}

type CalendarRow = ServiceRecord & { calendar_date: string };

function calendarRowsOf(rows: ServiceRecord[]): { dated: CalendarRow[]; unresolved: ServiceRecord[] } {
  const dated: CalendarRow[] = [];
  const unresolved: ServiceRecord[] = [];
  for (const row of rows) {
    if (row.record_status !== "active") continue;
    if (row.work_date) {
      if (row.work_date < PAST_CALENDAR_FROM || row.work_date > PAST_CALENDAR_TO) continue;
      dated.push({ ...row, calendar_date: row.work_date });
      continue;
    }
    const days = expandUndatedCalendarDays(row.work_date_text ?? "", row.source_month ?? "");
    if (!days) {
      unresolved.push(row);
      continue;
    }
    for (const day of days) {
      if (day < PAST_CALENDAR_FROM || day > PAST_CALENDAR_TO) continue;
      dated.push({ ...row, work_date: day, calendar_date: day });
    }
  }
  return { dated, unresolved };
}

/** 同じ日・同じお客様・同じ作業者・同じ区分で、Excel上で連続する機械行だけを1枚へまとめる。 */
export function serviceRecordsToPastTickets(rows: ServiceRecord[]): Schedule[] {
  const { dated } = calendarRowsOf(rows);
  const orderedRows = [...dated].sort((a, b) => {
    if (a.calendar_date !== b.calendar_date) return a.calendar_date < b.calendar_date ? -1 : 1;
    const aSheet = a.source_sheet ?? "";
    const bSheet = b.source_sheet ?? "";
    if (aSheet !== bSheet) return aSheet < bSheet ? -1 : 1;
    return (a.source_row ?? a.unit_index) - (b.source_row ?? b.unit_index) || a.id.localeCompare(b.id);
  });
  const groups = new Map<string, CalendarRow[]>();
  let cluster = 0;
  let prevKey = "";
  let prevSheet = "";
  let prevRow: number | null = null;
  for (const row of orderedRows) {
    const base = pastTicketGroupKey({ ...row, work_date: row.calendar_date });
    const sheet = row.source_sheet ?? "";
    const sourceRow = row.source_row ?? null;
    const consecutive =
      prevKey === base &&
      prevSheet === sheet &&
      prevRow != null &&
      sourceRow != null &&
      sourceRow === prevRow + 1;
    if (!consecutive) cluster += 1;
    const groupKey = `${base}|${cluster}`;
    const list = groups.get(groupKey) ?? [];
    list.push(row);
    groups.set(groupKey, list);
    prevKey = base;
    prevSheet = sheet;
    prevRow = sourceRow;
  }

  const tickets: Schedule[] = [];
  for (const [key, list] of groups) {
    const ordered = [...list].sort(
      (a, b) => (a.source_row ?? a.unit_index) - (b.source_row ?? b.unit_index) || a.id.localeCompare(b.id)
    );
    const first = ordered[0];
    if (!first) continue;
    const entryType = pastTicketEntryType(first);
    const units: ScheduleEquipmentUnit[] = ordered.map((row, index) => ({
      unit_index: index + 1,
      equipment_name: row.equipment_name,
      inspection_type: row.work_content,
      member_ids: [],
    }));
    const title = first.company_name.trim() || first.work_content.trim();
    tickets.push(
      emptySchedule({
        id: `past:${key}`,
        schedule_date: first.calendar_date,
        entry_type: entryType,
        site_name: entryType === "visit" ? first.company_name : "",
        customer_name: entryType === "visit" ? "" : title,
        equipment_name: units[0]?.equipment_name ?? "",
        inspection_type: units[0]?.inspection_type ?? "",
        equipment_name_2: units[1]?.equipment_name ?? "",
        inspection_type_2: units[1]?.inspection_type ?? "",
        equipment_units: units,
        notes: "",
        display_only: true,
        display_workers: first.workers,
        source_id: first.id,
        source_record_ids: ordered.map((row) => row.id),
      })
    );
  }
  return tickets.sort((a, b) => a.schedule_date.localeCompare(b.schedule_date) || a.site_name.localeCompare(b.site_name));
}

export function unresolvedUndatedCalendarRows(rows: ServiceRecord[]): ServiceRecord[] {
  return calendarRowsOf(rows).unresolved;
}
