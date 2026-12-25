import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { workDatesBetween, type BusinessDayOverridesMap } from "@/lib/schedule/business-days";
import { promoteDatesError, promoteWorkDates } from "@/lib/schedule/held-work";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const { id } = await context.params;
  let body: { start?: string; end?: string; multi?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json(400, { error: "リクエスト形式が不正です。" });
  }
  const start = String(body.start ?? "");
  const end = String(body.end ?? start);
  const multi = body.multi === true;
  const supabase = createSupabaseAdmin();
  const rangeEnd = multi ? end : start;
  const { data: overrideRows, error: overrideError } = await supabase
    .from("schedule_business_day_overrides")
    .select("override_date,is_business_day,note")
    .gte("override_date", start)
    .lte("override_date", rangeEnd);
  if (overrideError && overrideError.code !== "42P01" && overrideError.code !== "PGRST205") {
    return json(400, { error: "営業日を確認できませんでした。" });
  }
  const overrides: BusinessDayOverridesMap = {};
  for (const row of overrideRows ?? []) {
    const item = row as { override_date: string; is_business_day: boolean; note: string | null };
    overrides[item.override_date] = {
      override_date: item.override_date,
      is_business_day: Boolean(item.is_business_day),
      note: item.note ?? "",
    };
  }
  const dates = promoteWorkDates(start, end, multi, overrides);
  const invalid = promoteDatesError(dates);
  if (invalid || !dates) return json(400, { error: invalid || "日付を選んでください。カレンダーには入れません。" });
  if (!multi && dates.length === 1 && !workDatesBetween(dates[0], dates[0], overrides)?.length) {
    // 1日指定はその日を使う。複数日で作業日が無い場合は promoteWorkDates が null。
  }
  const before = await snapshotRow(supabase, "held_works", id);
  if (!before || before.deleted_at) {
    return json(404, { error: "この保留工事はすでにカレンダーへ移っているか、削除されています。" });
  }
  const { data, error } = await supabase.rpc("promote_held_work", { p_id: id, p_dates: dates });
  if (error) {
    const message = error.message ?? "";
    if (error.code === "P0002" || message.includes("見つかりません")) {
      return json(404, { error: "この保留工事はすでにカレンダーへ移っているか、削除されています。" });
    }
    if (error.code === "42883" || message.includes("promote_held_work") || message.includes("held_works")) {
      return json(503, {
        error:
          "保留工事の準備がまだできていません。supabase/migrations/044_held_works_sales_complete_remaining.sql を適用してください。",
      });
    }
    return json(400, { error: message || "カレンダーへ登録できませんでした。保留工事はそのまま残しています。" });
  }
  const savedId = typeof data === "string" ? data : "";
  if (savedId) {
    const { loadSeriesRows } = await import("@/lib/supabase/schedule-series");
    const { syncServiceRecordsAfterScheduleChange } = await import("@/lib/service-records/sync");
    try {
      const rows = await loadSeriesRows(supabase, savedId);
      await syncServiceRecordsAfterScheduleChange(supabase, {
        savedIds: rows.length > 0 ? rows.map((row) => row.id) : [savedId],
        request,
      });
    } catch {
      await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: [savedId], request });
    }
  }
  const afterSchedule = savedId ? await snapshotRow(supabase, "schedules", savedId) : null;
  await auditWrite(request, {
    feature: "held_works",
    action: "complete",
    targetId: id,
    targetName: targetNameFrom(before, ["customer_name", "site_name"]),
    before,
    after: { heldWorkId: id, scheduleId: savedId || data, dates, schedule: afterSchedule },
    summary: "保留工事をカレンダーへ登録",
  });
  return json(200, { id: data });
}
