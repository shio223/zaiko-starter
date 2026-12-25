import { displayWorkDate, sortWorkDate } from "@/lib/service-records/display";
import type { ServiceRecord } from "@/lib/service-records/types";

export type ServiceRecordGroup = {
  key: string;
  scheduleId: string | null;
  workDate: string;
  rows: ServiceRecord[];
};

function sortDate(row: ServiceRecord): string {
  return sortWorkDate(row) || displayWorkDate(row);
}

function groupKey(row: ServiceRecord): string {
  if (row.source_kind === "visit" && row.schedule_id) {
    return `visit:${row.schedule_id}:${row.work_date ?? ""}`;
  }
  if (row.source_kind === "import") {
    return `import:${displayWorkDate(row)}:${row.company_name}:${row.source_sheet ?? ""}`;
  }
  return `row:${row.id}`;
}

/** 絞り込み後も同じ予定の機械が離れないよう、予定IDと作業日でまとめ直す */
export function groupServiceRecords(rows: ServiceRecord[]): ServiceRecordGroup[] {
  const groups: ServiceRecordGroup[] = [];
  const indexByKey = new Map<string, number>();
  const sorted = [...rows].sort((a, b) => {
    const aDate = sortDate(a);
    const bDate = sortDate(b);
    if (aDate !== bDate) return aDate < bDate ? -1 : 1;
    const aSched = a.schedule_id ?? a.source_sheet ?? a.id;
    const bSched = b.schedule_id ?? b.source_sheet ?? b.id;
    if (aSched !== bSched) return aSched < bSched ? -1 : 1;
    if ((a.source_row ?? 0) !== (b.source_row ?? 0)) return (a.source_row ?? 0) - (b.source_row ?? 0);
    if (a.unit_index !== b.unit_index) return a.unit_index - b.unit_index;
    return a.id < b.id ? -1 : 1;
  });

  for (const row of sorted) {
    const key = groupKey(row);
    const existing = indexByKey.get(key);
    if (existing === undefined) {
      indexByKey.set(key, groups.length);
      groups.push({
        key,
        scheduleId: row.schedule_id,
        workDate: displayWorkDate(row),
        rows: [row],
      });
    } else {
      groups[existing]?.rows.push(row);
    }
  }
  return groups;
}

export function rowMatchesFilters(
  row: ServiceRecord,
  filters: Record<string, string>
): boolean {
  for (const [key, raw] of Object.entries(filters)) {
    const needle = raw.trim().toLowerCase();
    if (!needle) continue;
    if (key === "work_date") {
      const hay = `${displayWorkDate(row)} ${row.work_date ?? ""} ${row.work_date_text ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) return false;
      continue;
    }
    const value = String((row as Record<string, unknown>)[key] ?? "").toLowerCase();
    if (!value.includes(needle)) return false;
  }
  return true;
}

export function rowMatchesSearch(row: ServiceRecord, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const hay = [
    displayWorkDate(row),
    row.work_date,
    row.work_date_text,
    row.company_name,
    row.equipment_name,
    row.machine_number,
    row.facility_name,
    row.category,
    row.work_content,
    row.work_hours,
    row.customer_contact,
    row.workers,
    row.report_status,
    row.spass_status,
    row.slip_number,
    row.notes,
  ]
    .map((value) => String(value ?? "").toLowerCase())
    .join(" ");
  return hay.includes(needle);
}
