export const SERVICE_RECORD_CATEGORIES = [
  "整備",
  "突発",
  "試運転",
  "試運転（S）",
  "クレーム",
  "ｸﾚｰﾑ",
  "巡回",
  "突発（S）",
  "納品",
  "その他",
] as const;

export const SERVICE_RECORD_REPORTS = [
  "用紙/当日渡し",
  "データ/メール",
  "ﾃﾞｰﾀ/ﾒｰﾙ",
  "データ/郵送",
  "ﾃﾞｰﾀ/郵送",
  "データ/FAX",
  "ﾃﾞｰﾀ/FAX",
  "無（不要）",
  "－",
  "未送付",
] as const;

export const SERVICE_RECORD_SPASS = ["登録", "確定", "未登録", "不要", "－"] as const;

export const SERVICE_RECORD_COLUMNS = [
  { key: "work_date", label: "作業日" },
  { key: "company_name", label: "出頭先・お客様名" },
  { key: "equipment_name", label: "機械型式" },
  { key: "machine_number", label: "機械番号" },
  { key: "facility_name", label: "設備名" },
  { key: "category", label: "区分" },
  { key: "work_content", label: "作業内容" },
  { key: "work_hours", label: "稼働時間" },
  { key: "customer_contact", label: "客先担当" },
  { key: "workers", label: "作業者" },
  { key: "report_status", label: "報告書" },
  { key: "spass_status", label: "S-Pass" },
  { key: "slip_number", label: "伝票番号" },
  { key: "notes", label: "備考" },
] as const;

export type ServiceRecordColumnKey = (typeof SERVICE_RECORD_COLUMNS)[number]["key"];

export const SERVICE_RECORD_EDITABLE = [
  "machine_number",
  "facility_name",
  "category",
  "work_content",
  "work_hours",
  "customer_contact",
  "workers",
  "report_status",
  "spass_status",
  "slip_number",
  "notes",
] as const;

export const SERVICE_RECORD_MANUAL_EDITABLE = [
  "work_date",
  "company_name",
  "equipment_name",
  ...SERVICE_RECORD_EDITABLE,
] as const;

export type ServiceRecordEditableKey = (typeof SERVICE_RECORD_MANUAL_EDITABLE)[number];

export const SERVICE_RECORD_INPUT_HEADERS = [
  "machine_number",
  "facility_name",
  "category",
  "work_content",
  "work_hours",
  "customer_contact",
  "report_status",
  "spass_status",
  "slip_number",
  "notes",
] as const;

export function isServiceRecordTrialOrClaim(category: string): boolean {
  const value = category.trim();
  return value === "試運転" || value === "クレーム" || value === "ｸﾚｰﾑ";
}

export function categoryFromWorkContent(workContent: string): string {
  const value = workContent.trim();
  if (value === "納品" || value === "巡回") return value;
  return "";
}

export const SERVICE_RECORDS_MISSING_MESSAGE =
  "サービス実績の準備がまだできていません。supabase/migrations/054_service_records.sql の適用が必要です。";
