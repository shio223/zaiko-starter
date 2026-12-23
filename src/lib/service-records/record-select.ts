import type { SupabaseClient } from "@supabase/supabase-js";
import type { ServiceRecord } from "@/lib/service-records/types";

export const SERVICE_RECORD_SELECT =
  "id,source_kind,schedule_id,machine_key,emergency_id,work_date,customer_name,site_name,company_name,equipment_name,machine_number,category,category_manual,work_content,work_hours,customer_contact,workers,report_status,spass_status,slip_number,notes,unit_index,record_status,updated_at,work_date_text,source_month,source_file,source_sheet,source_row,matched_schedule_id,matched_emergency_id,import_locked";

export const SERVICE_RECORD_SELECT_BASE =
  "id,source_kind,schedule_id,machine_key,emergency_id,work_date,customer_name,site_name,company_name,equipment_name,machine_number,category,category_manual,work_content,work_hours,customer_contact,workers,report_status,spass_status,slip_number,notes,unit_index,record_status,updated_at";

function missingImportColumns(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return /work_date_text|source_month|import_locked|source_file/.test(error.message ?? "");
}

export async function loadServiceRecordsForMonth(
  supabase: SupabaseClient,
  month: string,
  range: { from: string; to: string }
): Promise<{ data: ServiceRecord[]; error: { message: string; code?: string } | null }> {
  const dated = await supabase
    .from("service_records")
    .select(SERVICE_RECORD_SELECT)
    .gte("work_date", range.from)
    .lte("work_date", range.to)
    .in("record_status", ["active", "deleted"])
    .order("work_date", { ascending: true, nullsFirst: false })
    .order("unit_index", { ascending: true });

  if (dated.error && missingImportColumns(dated.error)) {
    const fallback = await supabase
      .from("service_records")
      .select(SERVICE_RECORD_SELECT_BASE)
      .gte("work_date", range.from)
      .lte("work_date", range.to)
      .in("record_status", ["active", "deleted"])
      .order("work_date", { ascending: true })
      .order("unit_index", { ascending: true });
    return {
      data: (fallback.data ?? []) as ServiceRecord[],
      error: fallback.error,
    };
  }
  if (dated.error) return { data: [], error: dated.error };

  const undated = await supabase
    .from("service_records")
    .select(SERVICE_RECORD_SELECT)
    .is("work_date", null)
    .eq("source_month", month)
    .in("record_status", ["active", "deleted"])
    .order("source_row", { ascending: true });
  if (undated.error && missingImportColumns(undated.error)) {
    return { data: (dated.data ?? []) as ServiceRecord[], error: null };
  }
  if (undated.error) return { data: [], error: undated.error };

  return {
    data: [...((dated.data ?? []) as ServiceRecord[]), ...((undated.data ?? []) as ServiceRecord[])],
    error: null,
  };
}
