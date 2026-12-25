export type CalendarTrashRow = {
  id: string;
  deleted_at: string;
  target_kind: string;
  target_id: string;
  related_ids: Record<string, unknown>;
  customer_name: string;
  work_date: string | null;
  equipment_summary: Array<Record<string, string>>;
  snapshot: unknown;
  device_id: string | null;
  device_name: string;
  operator_name: string | null;
  extension_number: string | null;
  deleted_by: string;
  restored_at: string | null;
};

export const TRASH_KIND_LABELS: Record<string, string> = {
  schedule: "予定全体",
  series: "複数日予定",
  series_day: "連続予定の対象日",
  unit: "機器",
  held_work: "保留工事",
  emergency: "突発対応",
};
