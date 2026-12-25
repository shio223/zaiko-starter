import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import { writeCaseOwner } from "@/lib/supabase/schedule-series";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { syncServiceRecordsAfterScheduleChange } from "@/lib/service-records/sync";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: {
    scanKey?: string;
    schedule?: Record<string, unknown>;
    memberIds?: string[];
    caseOwner?: string | null;
    applyCaseOwner?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.scanKey || !body.schedule || !Array.isArray(body.memberIds)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase.rpc("save_scanned_schedule", {
    p_scan_key: body.scanKey,
    p_schedule: body.schedule,
    p_member_ids: body.memberIds,
  });

  if (error) {
    const missing =
      error.code === "PGRST202" ||
      error.code === "42883" ||
      error.message.includes("Could not find the function");
    return NextResponse.json(
      { error: error.message, code: error.code, missingFunction: missing },
      { status: missing ? 503 : 400 }
    );
  }

  const rows = (Array.isArray(data) ? data : [data]) as {
    saved_id: string;
    was_created: boolean;
  }[];
  const row = rows[0];
  if (!row?.saved_id) {
    return NextResponse.json(
      { error: "予定の登録結果を確認できませんでした。" },
      { status: 500 }
    );
  }

  // OCR からは案件担当者を推測しない。確認画面で選んだ値だけを保存する。
  if (body.applyCaseOwner && row.was_created) {
    const owner = normalizeCaseOwner(body.caseOwner);
    const written = await writeCaseOwner(supabase, [row.saved_id], owner);
    if (written === "missing" && owner) {
      return NextResponse.json(
        { error: "案件担当者を保存する準備がまだできていません。" },
        { status: 503 }
      );
    }
  }

  if (row.was_created) {
    await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: [row.saved_id], request });
    const after = await snapshotRow(supabase, "schedules", row.saved_id);
    await auditWrite(request, {
      feature: "schedule_today",
      action: "create",
      targetId: row.saved_id,
      targetName: targetNameFrom(after, ["customer_name", "site_name"]),
      before: null,
      after,
      summary: "スキャンから予定を登録",
    });
  }

  return NextResponse.json(
    { id: row.saved_id, created: Boolean(row.was_created), serverGuarded: true },
    { headers: { "Cache-Control": "no-store" } }
  );
}
