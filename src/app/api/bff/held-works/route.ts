import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import { normalizeEquipmentUnits } from "@/lib/schedule/equipment-units";
import { heldWorkError, normalizePreferredMonth, type HeldWorkInput } from "@/lib/schedule/held-work";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow } from "@/lib/operation-log/record";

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
    preferred_month: normalizePreferredMonth(body.preferred_month),
    parts_waiting: body.parts_waiting === true,
    member_ids: [...new Set(memberIds)],
    equipment_units: normalizeEquipmentUnits(units as never),
  };
}

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const supabase = createSupabaseAdmin();
  const first = await supabase
    .from("held_works")
    .select(
      "id,customer_name,site_name,notes,red_note,case_owner,is_tentative,is_remaining,preferred_month,parts_waiting,member_ids,equipment_units,schedule_changed,schedule_changed_reason,source_schedule_id,source_machine_key,source_unit_index,source_schedule_date,created_at,updated_at"
    )
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  let data: Array<Record<string, unknown>> | null = (first.data ?? null) as Array<Record<string, unknown>> | null;
  let error = first.error;
  if (error && /deleted_at/.test(error.message ?? "")) {
    const withoutDeleted = await supabase
      .from("held_works")
      .select(
        "id,customer_name,site_name,notes,red_note,case_owner,is_tentative,is_remaining,preferred_month,parts_waiting,member_ids,equipment_units,schedule_changed,schedule_changed_reason,source_schedule_id,source_machine_key,source_unit_index,source_schedule_date,created_at,updated_at"
      )
      .order("created_at", { ascending: false });
    data = (withoutDeleted.data ?? null) as Array<Record<string, unknown>> | null;
    error = withoutDeleted.error;
  }
  if (error && /schedule_changed|source_schedule_id|source_machine_key/.test(error.message ?? "")) {
    const withoutMove = await supabase
      .from("held_works")
      .select(
        "id,customer_name,site_name,notes,red_note,case_owner,is_tentative,is_remaining,preferred_month,parts_waiting,member_ids,equipment_units,created_at,updated_at"
      )
      .order("created_at", { ascending: false });
    data = (withoutMove.data ?? null) as Array<Record<string, unknown>> | null;
    error = withoutMove.error;
  }
  if (error) {
    if (missingTable(error)) return json(200, { ready: false, data: [] });
    const fallback = await supabase
      .from("held_works")
      .select(
        "id,customer_name,site_name,notes,red_note,case_owner,is_tentative,is_remaining,member_ids,equipment_units,created_at,updated_at"
      )
      .order("created_at", { ascending: false });
    if (fallback.error) return json(500, { error: "保留工事を取得できませんでした。" });
    return json(200, {
      ready: true,
      data: (fallback.data ?? []).map((row) => ({ ...row, preferred_month: null, parts_waiting: false })),
    });
  }
  return json(200, {
    ready: true,
    data: (data ?? []).map((row) => ({
      ...row,
      equipment_units: normalizeEquipmentUnits(
        (Array.isArray(row.equipment_units) ? row.equipment_units : []) as never
      ),
    })),
  });
}

export async function POST(request: Request) {
  return withBusinessIdempotency(request, "held-works", () => postHeldWork(request));
}

async function postHeldWork(request: Request) {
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
  let { data, error } = await supabase.from("held_works").insert(input).select("id").single();
  if (error && /preferred_month|parts_waiting/.test(error.message ?? "")) {
    if (input.preferred_month != null || input.parts_waiting) {
      return json(503, {
        error: "希望月と部品待ちの準備がまだできていません。supabase/migrations/055_held_works_sales_status.sql を適用してください。",
      });
    }
    const legacy = {
      customer_name: input.customer_name,
      site_name: input.site_name,
      notes: input.notes,
      red_note: input.red_note,
      case_owner: input.case_owner,
      is_tentative: input.is_tentative,
      is_remaining: input.is_remaining,
      member_ids: input.member_ids,
      equipment_units: input.equipment_units,
    };
    const retried = await supabase.from("held_works").insert(legacy).select("id").single();
    data = retried.data;
    error = retried.error;
  }
  if (error) {
    if (missingTable(error)) return json(503, { error: MISSING });
    return json(400, { error: "保留工事を保存できませんでした。" });
  }
  if (!data?.id) return json(400, { error: "保留工事を保存できませんでした。" });
  const after = await snapshotRow(supabase, "held_works", data.id);
  await auditWrite(request, {
    feature: "held_works",
    action: "create",
    targetId: data.id,
    targetName: String(after?.customer_name ?? input.customer_name ?? ""),
    before: null,
    after: after ?? input,
  });
  return json(200, { id: data.id });
}
