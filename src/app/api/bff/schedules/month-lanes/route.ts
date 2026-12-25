import type { SupabaseClient } from "@supabase/supabase-js";
import { bffError, bffGuard, bffJson, isMissingDbObject } from "@/lib/bff/guard";
import {
  MONTH_LANE_BLOCKED,
  MONTH_LANE_SCHEDULE_CHANGED,
  mergeMonthLaneAssignments,
  monthLaneMoveDisplaces,
  monthScheduleStamp,
  planMonthLaneMove,
} from "@/lib/schedule/month-lane-move";
import { type MonthLaneAssignment } from "@/lib/schedule/month-lanes";
import type { Schedule } from "@/lib/types/schedule";
import { groupSchedulesByDate } from "@/lib/utils/schedule";
import { datesOfMonth, isValidMonthKey, monthKeyOf } from "@/lib/utils/schedule-date";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

const MISSING =
  "予定の並び順を保存する準備がまだできていません。supabase/migrations/052_schedule_month_lanes.sql を適用してください。";

const LANE_SELECT =
  "id,schedule_date,entry_type,start_time,created_at,updated_at,series_id,series_length";

type LaneScheduleRow = {
  id: string;
  schedule_date: string;
  entry_type: Schedule["entry_type"];
  start_time: string | null;
  created_at: string;
  updated_at: string;
  series_id: string | null;
  series_length: number | null;
};

async function seriesOverlapsOutsideMonth(
  supabase: SupabaseClient,
  monthRows: LaneScheduleRow[],
  current: MonthLaneAssignment[],
  merged: MonthLaneAssignment[],
  month: string
): Promise<boolean> {
  const seriesIds = [
    ...new Set(
      monthRows
        .filter((row) => row.series_id && (row.series_length ?? 1) > 1)
        .map((row) => row.series_id as string)
    ),
  ];
  if (seriesIds.length === 0) return false;

  let seriesRows = await supabase
    .from("schedules")
    .select(LANE_SELECT)
    .in("series_id", seriesIds)
    .is("deleted_at", null);
  if (seriesRows.error && (seriesRows.error.message ?? "").includes("deleted_at")) {
    seriesRows = await supabase.from("schedules").select(LANE_SELECT).in("series_id", seriesIds);
  }
  if (seriesRows.error) return true;

  const outsideDates = [
    ...new Set(
      ((seriesRows.data ?? []) as LaneScheduleRow[])
        .map((row) => row.schedule_date)
        .filter((date) => monthKeyOf(date) !== month)
    ),
  ];
  if (outsideDates.length === 0) return false;

  const months = [...new Set(outsideDates.map((date) => monthKeyOf(date)))];
  for (const otherMonth of months) {
    const otherDates = datesOfMonth(otherMonth);
    let otherSchedules = await supabase
      .from("schedules")
      .select(LANE_SELECT)
      .gte("schedule_date", otherDates[0])
      .lte("schedule_date", otherDates[otherDates.length - 1])
      .is("deleted_at", null);
    if (otherSchedules.error && (otherSchedules.error.message ?? "").includes("deleted_at")) {
      otherSchedules = await supabase
        .from("schedules")
        .select(LANE_SELECT)
        .gte("schedule_date", otherDates[0])
        .lte("schedule_date", otherDates[otherDates.length - 1]);
    }
    if (otherSchedules.error) return true;
    const otherByDate = groupSchedulesByDate(
      ((otherSchedules.data ?? []) as LaneScheduleRow[]).map(asSchedule)
    );
    if (monthLaneMoveDisplaces(otherDates, otherByDate, current, merged)) return true;
  }
  return false;
}

function asSchedule(row: LaneScheduleRow): Schedule {
  return {
    id: row.id,
    schedule_date: row.schedule_date,
    entry_type: row.entry_type,
    customer_name: "",
    site_name: "",
    equipment_name: "",
    inspection_type: "",
    equipment_name_2: "",
    inspection_type_2: "",
    equipment2_member_ids: [],
    equipment_units: [],
    start_time: row.start_time,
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
    series_id: row.series_id,
    series_start: null,
    series_end: null,
    series_index: null,
    series_length: row.series_length,
    case_owner: null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    member_ids: [],
  };
}

async function loadAssignments(supabase: SupabaseClient) {
  const lanes = await supabase
    .from("schedule_month_lanes")
    .select("schedule_id,series_id,lane,updated_at")
    .order("id", { ascending: true });
  return lanes;
}

/** 月間予定の表示列。閲覧専用端末も読み取りだけできる。 */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const lanes = await loadAssignments(guard.supabase);
  if (lanes.error) {
    if (isMissingDbObject(lanes.error)) {
      return bffJson({ lanes: [], revision: "0:", supported: false });
    }
    return bffError(lanes.error.message, 500, { code: lanes.error.code });
  }

  const revision = await guard.supabase.rpc("schedule_month_lanes_revision");
  if (revision.error) {
    if (isMissingDbObject(revision.error)) {
      return bffJson({ lanes: [], revision: "0:", supported: false });
    }
    return bffError(revision.error.message, 500, { code: revision.error.code });
  }

  return bffJson({
    lanes: ((lanes.data ?? []) as MonthLaneAssignment[]).map((row) => ({
      schedule_id: row.schedule_id,
      series_id: row.series_id,
      lane: row.lane,
    })),
    revision: typeof revision.data === "string" ? revision.data : "0:",
    supported: true,
  });
}

/** 表示列だけを保存する。予定の日付・担当者・作業内容は更新しない。 */
export async function POST(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  let body: {
    scheduleId?: string;
    targetLane?: number;
    month?: string;
    expectedRevision?: string;
    scheduleStamp?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return bffError("リクエスト形式が不正です。", 400);
  }

  if (
    !body.scheduleId ||
    !isValidMonthKey(body.month) ||
    typeof body.targetLane !== "number" ||
    typeof body.expectedRevision !== "string" ||
    typeof body.scheduleStamp !== "string"
  ) {
    return bffError("入力内容を確認してください。", 400);
  }

  const dates = datesOfMonth(body.month);
  let schedules = await guard.supabase
    .from("schedules")
    .select(LANE_SELECT)
    .gte("schedule_date", dates[0])
    .lte("schedule_date", dates[dates.length - 1])
    .is("deleted_at", null);
  if (schedules.error && (schedules.error.message ?? "").includes("deleted_at")) {
    schedules = await guard.supabase
      .from("schedules")
      .select(LANE_SELECT)
      .gte("schedule_date", dates[0])
      .lte("schedule_date", dates[dates.length - 1]);
  }
  if (schedules.error) {
    return bffError(schedules.error.message, 500, { code: schedules.error.code });
  }

  const lanes = await loadAssignments(guard.supabase);
  if (lanes.error) {
    if (isMissingDbObject(lanes.error)) return bffError(MISSING, 503, { code: "month_lanes_missing" });
    return bffError(lanes.error.message, 500, { code: lanes.error.code });
  }

  const revision = await guard.supabase.rpc("schedule_month_lanes_revision");
  if (revision.error) {
    if (isMissingDbObject(revision.error)) return bffError(MISSING, 503, { code: "month_lanes_missing" });
    return bffError(revision.error.message, 500, { code: revision.error.code });
  }
  const currentRevision = typeof revision.data === "string" ? revision.data : "0:";
  if (currentRevision !== body.expectedRevision) {
    return bffError("他の端末で予定の並びが更新されました。最新の並びを確認してください。", 409, {
      code: "month_lane_conflict",
    });
  }

  const rows = (schedules.data ?? []) as LaneScheduleRow[];
  if (monthScheduleStamp(rows) !== body.scheduleStamp) {
    return bffError(MONTH_LANE_SCHEDULE_CHANGED, 409, { code: "month_lane_schedule_changed" });
  }
  const planned = planMonthLaneMove({
    dates,
    schedulesByDate: groupSchedulesByDate(rows.map(asSchedule)),
    assignments: (lanes.data ?? []) as MonthLaneAssignment[],
    scheduleId: body.scheduleId,
    targetLane: body.targetLane,
  });
  if (!planned.ok) return bffError(planned.error, 409, { code: "month_lane_blocked" });
  if (!planned.changed) {
    return bffJson({ revision: currentRevision, lanes: planned.assignments });
  }

  const currentAssignments = (lanes.data ?? []) as MonthLaneAssignment[];
  const outsideBlocked = await seriesOverlapsOutsideMonth(
    guard.supabase,
    rows,
    currentAssignments,
    mergeMonthLaneAssignments(currentAssignments, planned.assignments),
    body.month
  );
  if (outsideBlocked) return bffError(MONTH_LANE_BLOCKED, 409, { code: "month_lane_blocked" });

  const saved = await guard.supabase.rpc("save_schedule_month_lanes", {
    p_rows: planned.assignments,
    p_expected_revision: body.expectedRevision,
  });
  if (saved.error) {
    if (isMissingDbObject(saved.error)) return bffError(MISSING, 503, { code: "month_lanes_missing" });
    if (saved.error.message.includes("他の端末で予定の並びが更新されました")) {
      return bffError(saved.error.message, 409, { code: "month_lane_conflict" });
    }
    return bffError(saved.error.message, 400);
  }

  const after = await snapshotRow(guard.supabase, "schedules", body.scheduleId);
  await auditWrite(request, {
    feature: "schedule_month",
    action: "update",
    targetId: body.scheduleId,
    targetName: targetNameFrom(after, ["customer_name", "site_name"]) || body.scheduleId,
    before: { lanes: currentAssignments, revision: currentRevision },
    after: { lanes: planned.assignments, revision: saved.data, month: body.month, targetLane: body.targetLane },
    summary: "月間予定の表示列を変更",
  });
  return bffJson({
    revision: typeof saved.data === "string" ? saved.data : currentRevision,
    lanes: planned.assignments,
  });
}
