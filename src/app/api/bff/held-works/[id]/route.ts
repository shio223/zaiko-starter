import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import { normalizeEquipmentUnits } from "@/lib/schedule/equipment-units";
import { heldWorkError } from "@/lib/schedule/held-work";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const { id } = await context.params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json(400, { error: "リクエスト形式が不正です。" });
  }
  const memberIds = Array.isArray(body.member_ids)
    ? body.member_ids.filter((item): item is string => typeof item === "string" && Boolean(item))
    : [];
  const input = {
    customer_name: String(body.customer_name ?? "").trim(),
    site_name: String(body.site_name ?? "").trim(),
    notes: String(body.notes ?? "").trim(),
    red_note: String(body.red_note ?? "").trim(),
    case_owner: normalizeCaseOwner(body.case_owner),
    is_tentative: body.is_tentative === true,
    is_remaining: body.is_remaining === true,
    member_ids: [...new Set(memberIds)],
    equipment_units: normalizeEquipmentUnits(
      (Array.isArray(body.equipment_units) ? body.equipment_units : []) as never
    ),
  };
  const invalid = heldWorkError(input);
  if (invalid) return json(400, { error: invalid });
  const supabase = createSupabaseAdmin();
  const { error } = await supabase.from("held_works").update(input).eq("id", id);
  if (error) return json(400, { error: "保留工事を保存できませんでした。" });
  return json(200, { ok: true });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const { id } = await context.params;
  const supabase = createSupabaseAdmin();
  const { error } = await supabase.from("held_works").delete().eq("id", id);
  if (error) return json(400, { error: "保留工事を削除できませんでした。" });
  return json(200, { ok: true });
}
