import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isIsoDate } from "@/lib/bff/guard";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

type OverrideRow = {
  override_date: string;
  is_business_day: boolean;
  note: string;
};

/** 期間内の個別上書きを取得（未登録日はアプリ既定ルール） */
export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const url = new URL(request.url);
  const fromDate = url.searchParams.get("from");
  const toDate = url.searchParams.get("to");
  if (!isIsoDate(fromDate) || !isIsoDate(toDate)) {
    return NextResponse.json({ error: "from / to が必要です。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("schedule_business_day_overrides")
    .select("override_date,is_business_day,note")
    .gte("override_date", fromDate)
    .lte("override_date", toDate)
    .order("override_date", { ascending: true });

  if (error) {
    const missing =
      error.code === "42P01" ||
      error.code === "PGRST205" ||
      error.message.includes("does not exist");
    if (missing) {
      return NextResponse.json(
        { data: [] as OverrideRow[], supported: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    { data: (data ?? []) as OverrideRow[], supported: true },
    { headers: { "Cache-Control": "no-store" } }
  );
}

type UpsertItem = {
  override_date: string;
  is_business_day: boolean;
  note?: string;
};

/**
 * 個別上書きの保存・削除。
 * upsert: 営業日／休日の指定。removeDates: 上書きを消して既定ルールに戻す。
 * 登録済みの予定は変更しない。
 */
export async function PUT(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: { upsert?: UpsertItem[]; removeDates?: string[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const upsert = Array.isArray(body.upsert) ? body.upsert : [];
  const removeDates = Array.isArray(body.removeDates) ? body.removeDates : [];
  for (const item of upsert) {
    if (!isIsoDate(item.override_date) || typeof item.is_business_day !== "boolean") {
      return NextResponse.json({ error: "上書き内容を確認してください。" }, { status: 400 });
    }
  }
  for (const date of removeDates) {
    if (!isIsoDate(date)) {
      return NextResponse.json({ error: "削除する日付を確認してください。" }, { status: 400 });
    }
  }

  const supabase = createSupabaseAdmin();

  if (removeDates.length > 0) {
    const removed = await supabase
      .from("schedule_business_day_overrides")
      .delete()
      .in("override_date", removeDates);
    if (removed.error) {
      return NextResponse.json({ error: removed.error.message }, { status: 400 });
    }
  }

  if (upsert.length > 0) {
    const rows = upsert.map((item) => ({
      override_date: item.override_date,
      is_business_day: item.is_business_day,
      note: typeof item.note === "string" ? item.note.trim() : "",
      updated_at: new Date().toISOString(),
    }));
    const saved = await supabase.from("schedule_business_day_overrides").upsert(rows, {
      onConflict: "override_date",
    });
    if (saved.error) {
      const missing =
        saved.error.code === "42P01" ||
        saved.error.code === "PGRST205" ||
        saved.error.message.includes("does not exist");
      if (missing) {
        return NextResponse.json(
          {
            error:
              "営業日設定のテーブルがまだありません。supabase/migrations/034_business_days_and_dual_equipment.sql を適用してください。",
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: saved.error.message }, { status: 400 });
    }
  }

  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
