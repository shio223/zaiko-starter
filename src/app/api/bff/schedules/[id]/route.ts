import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isMissingSeriesColumn, loadSeriesRows, seriesColumnsReady } from "@/lib/supabase/schedule-series";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { syncServiceRecordsAfterScheduleChange } from "@/lib/service-records/sync";
import { isPastScheduleDate, PAST_SCHEDULE_DELETE_MESSAGE } from "@/lib/schedule/past-delete";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const { id } = await context.params;
  const supabase = createSupabaseAdmin();

  const current = await supabase
    .from("schedules")
    .select("id,schedule_date")
    .eq("id", id)
    .maybeSingle();
  if (current.error) {
    return NextResponse.json({ error: current.error.message }, { status: 400 });
  }
  if (!current.data) {
    return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
  }

  // 開いている日が昨日以前なら、シリーズの今日・未来日も含めて消さない
  if (isPastScheduleDate(String((current.data as { schedule_date: string }).schedule_date))) {
    return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
  }

  if (await seriesColumnsReady(supabase)) {
    try {
      const rows = await loadSeriesRows(supabase, id);
      const targets = rows.length > 0 ? rows : [{ id, schedule_date: String((current.data as { schedule_date: string }).schedule_date) }];
      const deletable = targets.filter((row) => !isPastScheduleDate(row.schedule_date));
      if (deletable.length === 0) {
        return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
      }
      const ids = deletable.map((row) => row.id);
      const { error } = await supabase.from("schedules").delete().in("id", ids);
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      await syncServiceRecordsAfterScheduleChange(supabase, { removedIds: ids });
      return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const message = error instanceof Error ? error.message : "消せませんでした。";
      if (!isMissingSeriesColumn({ message })) {
        return NextResponse.json({ error: message }, { status: 400 });
      }
    }
  }

  if (isPastScheduleDate(String((current.data as { schedule_date: string }).schedule_date))) {
    return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
  }

  const { error } = await supabase.from("schedules").delete().eq("id", id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  await syncServiceRecordsAfterScheduleChange(supabase, { removedIds: [id] });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
