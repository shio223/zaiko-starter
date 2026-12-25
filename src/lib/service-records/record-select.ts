import type { SupabaseClient } from "@supabase/supabase-js";
import type { ServiceRecord } from "@/lib/service-records/types";
import { isHiddenCalendarDerivedRecord } from "@/lib/service-records/windows";

export const SERVICE_RECORD_SELECT =
  "id,source_kind,schedule_id,machine_key,emergency_id,work_date,customer_name,site_name,company_name,equipment_name,machine_number,facility_name,facility_name_manual,category,category_manual,work_content,work_content_manual,machine_number_manual,work_hours,customer_contact,workers,workers_manual,report_status,spass_status,slip_number,slip_mark,notes,unit_index,record_status,updated_at,work_date_text,source_month,source_file,source_sheet,source_row,matched_schedule_id,matched_emergency_id,import_locked";

export const SERVICE_RECORD_SELECT_IMPORT =
  "id,source_kind,schedule_id,machine_key,emergency_id,work_date,customer_name,site_name,company_name,equipment_name,machine_number,facility_name,category,category_manual,work_content,work_hours,customer_contact,workers,report_status,spass_status,slip_number,slip_mark,notes,unit_index,record_status,updated_at,work_date_text,source_month,source_file,source_sheet,source_row,matched_schedule_id,matched_emergency_id,import_locked";

export const SERVICE_RECORD_SELECT_BASE =
  "id,source_kind,schedule_id,machine_key,emergency_id,work_date,customer_name,site_name,company_name,equipment_name,machine_number,facility_name,category,category_manual,work_content,work_hours,customer_contact,workers,report_status,spass_status,slip_number,slip_mark,notes,unit_index,record_status,updated_at";

function missingImportColumns(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return /work_date_text|source_month|import_locked|source_file/.test(error.message ?? "");
}

function withoutSlipMark(columns: string): string {
  return columns.replace(",slip_mark", "");
}

function withoutFacilityName(columns: string): string {
  return columns.replace(",facility_name", "");
}

function missingFacilityName(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return /facility_name/.test(error.message ?? "") && !/facility_name_manual/.test(error.message ?? "");
}

function missingFacilityManual(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return /facility_name_manual/.test(error.message ?? "");
}

function withoutFacilityManual(columns: string): string {
  return columns.replace(",facility_name_manual", "");
}

function missingManualFlags(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return /work_content_manual|machine_number_manual|workers_manual/.test(error.message ?? "");
}

export function visibleServiceRecords(rows: ServiceRecord[]): ServiceRecord[] {
  return rows
    .filter((row) => !isHiddenCalendarDerivedRecord(row))
    .map((row) => ({ ...row, facility_name: row.facility_name ?? "" }));
}

export async function loadServiceRecordsForMonth(
  supabase: SupabaseClient,
  month: string,
  range: { from: string; to: string }
): Promise<{ data: ServiceRecord[]; error: { message: string; code?: string } | null }> {
  const loadDated = (columns: string) =>
    supabase
      .from("service_records")
      .select(columns)
      .gte("work_date", range.from)
      .lte("work_date", range.to)
      .in("record_status", ["active", "deleted"])
      .order("work_date", { ascending: true, nullsFirst: false })
      .order("unit_index", { ascending: true });

  let dated = await loadDated(SERVICE_RECORD_SELECT);
  if (dated.error && missingFacilityManual(dated.error)) {
    dated = await loadDated(withoutFacilityManual(SERVICE_RECORD_SELECT));
  }
  if (dated.error && missingFacilityName(dated.error)) {
    dated = await loadDated(withoutFacilityName(withoutFacilityManual(SERVICE_RECORD_SELECT)));
  }
  if (dated.error && /slip_mark/.test(dated.error.message ?? "")) {
    dated = await loadDated(withoutSlipMark(SERVICE_RECORD_SELECT));
  }
  if (dated.error && missingFacilityName(dated.error)) {
    dated = await loadDated(withoutFacilityName(withoutSlipMark(SERVICE_RECORD_SELECT)));
  }
  if (dated.error && missingManualFlags(dated.error)) {
    dated = await loadDated(SERVICE_RECORD_SELECT_IMPORT);
  }
  if (dated.error && missingFacilityName(dated.error)) {
    dated = await loadDated(withoutFacilityName(SERVICE_RECORD_SELECT_IMPORT));
  }
  if (dated.error && /slip_mark/.test(dated.error.message ?? "")) {
    dated = await loadDated(withoutSlipMark(SERVICE_RECORD_SELECT_IMPORT));
  }
  if (dated.error && missingFacilityName(dated.error)) {
    dated = await loadDated(withoutFacilityName(withoutSlipMark(SERVICE_RECORD_SELECT_IMPORT)));
  }
  if (dated.error && missingImportColumns(dated.error)) {
    const fallbackFirst = await supabase
      .from("service_records")
      .select(SERVICE_RECORD_SELECT_BASE)
      .gte("work_date", range.from)
      .lte("work_date", range.to)
      .in("record_status", ["active", "deleted"])
      .order("work_date", { ascending: true })
      .order("unit_index", { ascending: true });
    let fallbackData: unknown = fallbackFirst.data;
    let fallbackError = fallbackFirst.error;
    if (fallbackError && missingFacilityName(fallbackError)) {
      const fallbackFacility = await supabase
        .from("service_records")
        .select(withoutFacilityName(SERVICE_RECORD_SELECT_BASE))
        .gte("work_date", range.from)
        .lte("work_date", range.to)
        .in("record_status", ["active", "deleted"])
        .order("work_date", { ascending: true })
        .order("unit_index", { ascending: true });
      fallbackData = fallbackFacility.data;
      fallbackError = fallbackFacility.error;
    }
    if (fallbackError && /slip_mark/.test(fallbackError.message ?? "")) {
      const fallbackRetry = await supabase
        .from("service_records")
        .select(withoutSlipMark(SERVICE_RECORD_SELECT_BASE))
        .gte("work_date", range.from)
        .lte("work_date", range.to)
        .in("record_status", ["active", "deleted"])
        .order("work_date", { ascending: true })
        .order("unit_index", { ascending: true });
      fallbackData = fallbackRetry.data;
      fallbackError = fallbackRetry.error;
    }
    return {
      data: visibleServiceRecords((fallbackData ?? []) as unknown as ServiceRecord[]),
      error: fallbackError,
    };
  }
  if (dated.error) return { data: [], error: dated.error };

  const loadUndated = (columns: string) =>
    supabase
      .from("service_records")
      .select(columns)
      .is("work_date", null)
      .eq("source_month", month)
      .in("record_status", ["active", "deleted"])
      .order("source_row", { ascending: true });

  let undated = await loadUndated(SERVICE_RECORD_SELECT);
  if (undated.error && missingFacilityManual(undated.error)) {
    undated = await loadUndated(withoutFacilityManual(SERVICE_RECORD_SELECT));
  }
  if (undated.error && missingFacilityName(undated.error)) {
    undated = await loadUndated(withoutFacilityName(withoutFacilityManual(SERVICE_RECORD_SELECT)));
  }
  if (undated.error && /slip_mark/.test(undated.error.message ?? "")) {
    undated = await loadUndated(withoutSlipMark(SERVICE_RECORD_SELECT));
  }
  if (undated.error && missingFacilityName(undated.error)) {
    undated = await loadUndated(withoutFacilityName(withoutSlipMark(SERVICE_RECORD_SELECT)));
  }
  if (undated.error && missingManualFlags(undated.error)) {
    undated = await loadUndated(SERVICE_RECORD_SELECT_IMPORT);
  }
  if (undated.error && missingFacilityName(undated.error)) {
    undated = await loadUndated(withoutFacilityName(SERVICE_RECORD_SELECT_IMPORT));
  }
  if (undated.error && /slip_mark/.test(undated.error.message ?? "")) {
    undated = await loadUndated(withoutSlipMark(SERVICE_RECORD_SELECT_IMPORT));
  }
  if (undated.error && missingFacilityName(undated.error)) {
    undated = await loadUndated(withoutFacilityName(withoutSlipMark(SERVICE_RECORD_SELECT_IMPORT)));
  }
  if (undated.error && missingImportColumns(undated.error)) {
    return { data: visibleServiceRecords((dated.data ?? []) as unknown as ServiceRecord[]), error: null };
  }
  if (undated.error) return { data: [], error: undated.error };

  return {
    data: visibleServiceRecords([
      ...((dated.data ?? []) as unknown as ServiceRecord[]),
      ...((undated.data ?? []) as unknown as ServiceRecord[]),
    ]),
    error: null,
  };
}
