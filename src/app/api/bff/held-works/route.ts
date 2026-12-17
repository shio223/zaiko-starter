import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import { normalizeEquipmentUnits } from "@/lib/schedule/equipment-units";
import { heldWorkError, type HeldWorkInput } from "@/lib/schedule/held-work";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";

const MISSING =
  "保留工事の準備がまだできていません。supabase/migrations/044_held_works_sales_complete_remaining.sql を適用してください。";

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function missingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return error.code === "42P01" || error.code === "PGRST205" || /held_works|does not exist|schema cache/i.test(message);
}

function readInput(body: Record<string, unknown>): HeldWorkInput {
  const units = Array.isArray(body.equipment_units) ? body.equipment_units : [];
  const memberIds = Array.isArray(body.member_ids)
    ? body.member_ids.filter((id): id is string => typeof id === "string" && Boolean(id))
    : [];
  return {
    customer_name: String(body.customer_name ?? "").trim(),
    site_name: String(body.site_name ?? "").trim(),
    notes: String(body.notes ?? "").trim(),
    red_note: String(body.red_note ?? "").trim(),
    case_owner: normalizeCaseOwner(body.case_owner),
    is_tentative: body.is_tentative === true,
    is_remaining: body.is_remaining === true,
    member_ids: [...new Set(memberIds)],
    equipment_units: normalizeEquipmentUnits(units as never),
  };
}

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("held_works")
    .select(
      "id,customer_name,site_name,notes,red_note,case_owner,is_tentative,is_remaining,member_ids,equipment_units,created_at,updated_at"
    )
    .order("created_at", { ascending: false });
  if (error) {
    if (missingTable(error)) return json(200, { ready: false, data: [] });
    return json(500, { error: "保留工事を取得できませんでした。" });
  }
  return json(200, { ready: true, data: data ?? [] });
}

export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json(400, { error: "リクエスト形式が不正です。" });
  }
  const input = readInput(body);
  const invalid = heldWorkError(input);
  if (invalid) return json(400, { error: invalid });
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase.from("held_works").insert(input).select("id").single();
  if (error) {
    if (missingTable(error)) return json(503, { error: MISSING });
    return json(400, { error: "保留工事を保存できませんでした。" });
  }
  return json(200, { id: data.id });
}
