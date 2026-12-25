import type { ServiceRecordEditableKey } from "@/lib/service-records/constants";

export type ServiceRecordStatus = "active" | "hidden" | "deleted";
export type ServiceRecordSource = "visit" | "emergency" | "manual" | "import";

export type ServiceRecord = {
  id: string;
  source_kind: ServiceRecordSource;
  schedule_id: string | null;
  machine_key: string | null;
  emergency_id: string | null;
  work_date: string | null;
  work_date_text?: string;
  source_month?: string;
  source_file?: string;
  source_sheet?: string;
  source_row?: number | null;
  matched_schedule_id?: string | null;
  matched_emergency_id?: string | null;
  import_locked?: boolean;
  customer_name: string;
  site_name: string;
  company_name: string;
  equipment_name: string;
  machine_number: string;
  facility_name: string;
  facility_name_manual?: boolean;
  category: string;
  category_manual: boolean;
  work_content: string;
  work_content_manual?: boolean;
  machine_number_manual?: boolean;
  work_hours: string;
  customer_contact: string;
  workers: string;
  workers_manual?: boolean;
  report_status: string;
  spass_status: string;
  slip_number: string;
  /** 伝票番号セルの表示。diagonal=斜線、yellow=黄色。番号本文とは別 */
  slip_mark?: string;
  notes: string;
  unit_index: number;
  record_status: ServiceRecordStatus;
  updated_at: string;
};

export type ServiceRecordPatch = Partial<Record<ServiceRecordEditableKey, string>> & {
  updated_at: string;
};

export function companyNameOf(siteName: string, customerName: string): string {
  const site = siteName.trim();
  if (site) return site;
  return customerName.trim();
}

export function hasManualServiceInput(row: {
  machine_number?: string;
  customer_contact?: string;
  work_hours?: string;
  report_status?: string;
  spass_status?: string;
  slip_number?: string;
  slip_mark?: string;
  notes?: string;
  category_manual?: boolean;
  facility_name_manual?: boolean;
}): boolean {
  return Boolean(
    row.category_manual ||
      row.facility_name_manual ||
      row.machine_number?.trim() ||
      row.customer_contact?.trim() ||
      row.work_hours?.trim() ||
      row.report_status?.trim() ||
      row.spass_status?.trim() ||
      row.slip_number?.trim() ||
      (row.slip_mark ?? "").trim() ||
      row.notes?.trim()
  );
}
