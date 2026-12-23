import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isMissingSeriesColumn, loadSeriesRows, seriesColumnsReady } from "@/lib/supabase/schedule-series";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { syncServiceRecordsAfterScheduleChange } from "@/lib/service-records/sync";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const { id } = await context.params;
  const supabase = createSupabaseAdmin();

  if (await seriesColumnsReady(supabase)) {
    try {
      const rows = await loadSeriesRows(supabase, id);
      const ids = rows.length > 0 ? rows.map((row) => row.id) : [id];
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

  const { error } = await supabase.from("schedules").delete().eq("id", id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  await syncServiceRecordsAfterScheduleChange(supabase, { removedIds: [id] });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
