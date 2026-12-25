import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isMissingSeriesColumn, loadSeriesRows, seriesColumnsReady } from "@/lib/supabase/schedule-series";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { syncServiceRecordsAfterScheduleChange } from "@/lib/service-records/sync";
import { isPastScheduleDate, PAST_SCHEDULE_DELETE_MESSAGE } from "@/lib/schedule/past-delete";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";
import {
  calendarActorStamp,
  hideSchedules,
  recordCalendarDeletion,
  snapshotScheduleBundle,
} from "@/lib/schedule/logical-delete";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: RouteContext) {
  return withBusinessIdempotency(request, "schedules/delete", () => deleteSchedule(request, context));
}

async function deleteSchedule(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const { id } = await context.params;
  const supabase = createSupabaseAdmin();

  const current = await supabase
    .from("schedules")
    .select("id,schedule_date,deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (current.error && /deleted_at/.test(current.error.message ?? "")) {
    const fallback = await supabase.from("schedules").select("id,schedule_date").eq("id", id).maybeSingle();
    if (fallback.error) {
      return NextResponse.json({ error: fallback.error.message }, { status: 400 });
    }
    if (!fallback.data) {
      return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
    }
  } else if (current.error) {
    return NextResponse.json({ error: current.error.message }, { status: 400 });
  } else if (!current.data || (current.data as { deleted_at?: string | null }).deleted_at) {
    return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
  }

  const currentDate = String(
    ((current.data as { schedule_date?: string } | null)?.schedule_date ?? "")
  );

  // 開いている日が昨日以前なら、シリーズの今日・未来日も含めて消さない
  if (isPastScheduleDate(currentDate)) {
    return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
  }

  const actor = await calendarActorStamp(request);

  if (await seriesColumnsReady(supabase)) {
    try {
      const rows = await loadSeriesRows(supabase, id);
      const targets = rows.length > 0 ? rows : [{ id, schedule_date: currentDate }];
      const deletable = targets.filter((row) => !isPastScheduleDate(row.schedule_date));
      if (deletable.length === 0) {
        return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
      }
      const ids = deletable.map((row) => row.id);
      const befores: Array<Record<string, unknown> | null> = [];
      for (const targetId of ids) {
        befores.push(await snapshotScheduleBundle(supabase, targetId));
      }
      await hideSchedules(supabase, ids, actor.deletedBy);
      await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: ids, request });
      const first = befores[0]?.schedule as Record<string, unknown> | undefined;
      await recordCalendarDeletion(supabase, {
        kind: ids.length > 1 ? "series" : "schedule",
        targetId: id,
        relatedIds: { schedule_ids: ids },
        customerName: String(first?.customer_name ?? ""),
        workDate: String(first?.schedule_date ?? currentDate),
        equipment: ((befores[0]?.equipment_units as Array<Record<string, unknown>>) ?? []),
        snapshot: { ids, rows: befores },
        actor,
      });
      await auditWrite(request, {
        feature: "schedule_today",
        action: "delete",
        targetId: id,
        targetName: targetNameFrom(first ?? null, ["customer_name", "site_name"]),
        before: { ids, rows: befores },
        after: null,
        summary: `予定削除: ${ids.length}件`,
        details: ids.map((targetId, index) => ({
          targetId,
          targetName: targetNameFrom(
            (befores[index]?.schedule as Record<string, unknown> | undefined) ?? null,
            ["customer_name", "site_name"]
          ),
          action: "delete",
          before: befores[index],
          after: null,
        })),
      });
      return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const message = error instanceof Error ? error.message : "消せませんでした。";
      if (!isMissingSeriesColumn({ message })) {
        return NextResponse.json({ error: message }, { status: 400 });
      }
    }
  }

  if (isPastScheduleDate(currentDate)) {
    return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
  }

  const before = await snapshotScheduleBundle(supabase, id);
  await hideSchedules(supabase, [id], actor.deletedBy);
  await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: [id], request });
  const schedule = (before?.schedule as Record<string, unknown> | undefined) ?? (await snapshotRow(supabase, "schedules", id));
  await recordCalendarDeletion(supabase, {
    kind: "schedule",
    targetId: id,
    relatedIds: { schedule_ids: [id] },
    customerName: String(schedule?.customer_name ?? ""),
    workDate: String(schedule?.schedule_date ?? currentDate),
    equipment: ((before?.equipment_units as Array<Record<string, unknown>>) ?? []),
    snapshot: before,
    actor,
  });
  await auditWrite(request, {
    feature: "schedule_today",
    action: "delete",
    targetId: id,
    targetName: targetNameFrom(schedule, ["customer_name", "site_name"]),
    before,
    after: null,
  });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
