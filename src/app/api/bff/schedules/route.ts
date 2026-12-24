import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  isMissingDualEquipmentColumn,
  isMissingSeriesColumn,
  loadEquipmentUnitsByScheduleIds,
} from "@/lib/supabase/schedule-series";
import { isMissingCaseOwnerColumn } from "@/lib/schedule/case-owner";
import { isMissingFactoryWorkColumn } from "@/lib/schedule/factory-work";
import { isMissingMarkColumn } from "@/lib/supabase/schedule-series";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

const BASE_SELECT =
  "id,schedule_date,entry_type,customer_name,site_name,equipment_name,inspection_type," +
  "start_time,end_time,notes,red_note,source_type,source_id,returned_at,created_at,updated_at," +
  "schedule_assignments(member_id)";

const SERIES_SELECT =
  BASE_SELECT + ",is_tentative,series_id,series_start,series_end,series_index,series_length";
const CASE_OWNER_SELECT = SERIES_SELECT + ",case_owner";
const DUAL_SELECT =
  CASE_OWNER_SELECT + ",equipment_name_2,inspection_type_2,equipment2_member_ids";
const FACTORY_SELECT = DUAL_SELECT + ",is_factory_work";
const MARK_SELECT = FACTORY_SELECT + ",is_remaining,sales_completed,sales_none";
const CHANGED_SELECT = MARK_SELECT + ",schedule_changed,schedule_changed_reason,visit_kind";

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const url = new URL(request.url);
  const fromDate = url.searchParams.get("from");
  const toDate = url.searchParams.get("to");
  if (!fromDate || !toDate) {
    return NextResponse.json({ error: "from / to が必要です。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const query = (select: string, hideDeleted: boolean) => {
    let next = supabase
      .from("schedules")
      .select(select)
      .gte("schedule_date", fromDate)
      .lte("schedule_date", toDate)
      .order("schedule_date", { ascending: true })
      .order("start_time", { ascending: true, nullsFirst: false });
    if (hideDeleted) next = next.is("deleted_at", null);
    return next;
  };

  let hideDeleted = true;
  let { data, error } = await query(CHANGED_SELECT, hideDeleted);
  if (error && (error.message ?? "").includes("deleted_at")) {
    hideDeleted = false;
    ({ data, error } = await query(CHANGED_SELECT, hideDeleted));
  }
  if (
    error &&
    ((error.message ?? "").includes("schedule_changed_reason") ||
      (error.message ?? "").includes("visit_kind"))
  ) {
    const withoutNew = await query(MARK_SELECT + ",schedule_changed", hideDeleted);
    data = withoutNew.data;
    error = withoutNew.error;
  }
  if (error && (error.message ?? "").includes("schedule_changed")) {
    const withoutChanged = await query(MARK_SELECT, hideDeleted);
    data = withoutChanged.data;
    error = withoutChanged.error;
  }
  if (error && (isMissingMarkColumn(error) || (error.message ?? "").includes("sales_none"))) {
    const withoutNone = await query(FACTORY_SELECT + ",is_remaining,sales_completed", hideDeleted);
    data = withoutNone.data;
    error = withoutNone.error;
  }
  if (error && isMissingMarkColumn(error)) {
    const withoutMarks = await query(FACTORY_SELECT, hideDeleted);
    data = withoutMarks.data;
    error = withoutMarks.error;
  }
  if (error && isMissingFactoryWorkColumn(error)) {
    const withoutFactory = await query(DUAL_SELECT, hideDeleted);
    data = withoutFactory.data;
    error = withoutFactory.error;
  }
  if (error && isMissingDualEquipmentColumn(error)) {
    const withoutDual = await query(CASE_OWNER_SELECT, hideDeleted);
    data = withoutDual.data;
    error = withoutDual.error;
  }
  if (error && isMissingCaseOwnerColumn(error)) {
    const withoutOwner = await query(SERIES_SELECT, hideDeleted);
    data = withoutOwner.data;
    error = withoutOwner.error;
  }
  if (error && isMissingSeriesColumn(error)) {
    const fallback = await query(BASE_SELECT, hideDeleted);
    data = fallback.data;
    error = fallback.error;
  }

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const rows = (data ?? []) as unknown as Array<Record<string, unknown> & { id: string }>;
  const ids = rows.map((row) => String(row.id ?? "")).filter(Boolean);
  let withUnits: Array<Record<string, unknown>> = rows.map((row) => ({
    ...row,
    equipment_units: [],
  }));
  try {
    const loaded = await loadEquipmentUnitsByScheduleIds(supabase, ids);
    if (loaded.status === "ok") {
      withUnits = rows.map((row) => ({
        ...row,
        equipment_units: loaded.bySchedule.get(String(row.id)) ?? [],
      }));
    }
  } catch (loadError) {
    return NextResponse.json(
      { error: loadError instanceof Error ? loadError.message : "機器情報の取得に失敗しました。" },
      { status: 500 }
    );
  }

  return NextResponse.json(
    { data: withUnits },
    { headers: { "Cache-Control": "no-store" } }
  );
}
