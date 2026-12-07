import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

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
  const select =
    "id,schedule_date,entry_type,customer_name,site_name,equipment_name,inspection_type," +
    "start_time,end_time,notes,red_note,source_type,source_id,returned_at,created_at,updated_at," +
    "schedule_assignments(member_id)";

  const { data, error } = await supabase
    .from("schedules")
    .select(select)
    .gte("schedule_date", fromDate)
    .lte("schedule_date", toDate)
    .order("schedule_date", { ascending: true })
    .order("start_time", { ascending: true, nullsFirst: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    { data: data ?? [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}
