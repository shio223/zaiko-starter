import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import { normalizeEquipmentUnits } from "@/lib/schedule/equipment-units";
import { heldWorkError, normalizePreferredMonth } from "@/lib/schedule/held-work";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow } from "@/lib/operation-log/record";
import { calendarActorStamp, hideHeldWork, recordCalendarDeletion } from "@/lib/schedule/logical-delete";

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
    preferred_month: normalizePreferredMonth(body.preferred_month),
    parts_waiting: body.parts_waiting === true,
    member_ids: [...new Set(memberIds)],
    equipment_units: normalizeEquipmentUnits(
      (Array.isArray(body.equipment_units) ? body.equipment_units : []) as never
    ),
  };
  const changedUnits = input.equipment_units.filter((unit) => unit.schedule_changed);
  const heldPatch = {
    ...input,
    schedule_changed: changedUnits.length > 0 || body.schedule_changed === true,
    schedule_changed_reason:
      changedUnits[0]?.schedule_changed_reason ||
      (typeof body.schedule_changed_reason === "string" ? body.schedule_changed_reason.trim() : ""),
  };
  const invalid = heldWorkError(input);
  if (invalid) return json(400, { error: invalid });
  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, "held_works", id);
  if (!before || before.deleted_at) return json(404, { error: "保留工事が見つかりません。" });
  let { error } = await supabase.from("held_works").update(heldPatch).eq("id", id).is("deleted_at", null);
  if (error && /schedule_changed/.test(error.message ?? "")) {
    const withoutChanged = { ...input };
    const retriedChanged = await supabase.from("held_works").update(withoutChanged).eq("id", id);
    error = retriedChanged.error;
  }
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
    const retried = await supabase.from("held_works").update(legacy).eq("id", id);
    error = retried.error;
  }
  if (error) return json(400, { error: "保留工事を保存できませんでした。" });
  const after = await snapshotRow(supabase, "held_works", id);
  await auditWrite(request, {
    feature: "held_works",
    action: "update",
    targetId: id,
    targetName: String(after?.customer_name ?? before?.customer_name ?? ""),
    before,
    after,
  });
  return json(200, { ok: true });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessIdempotency(request, "held-works/delete", () => deleteHeldWork(request, context));
}

async function deleteHeldWork(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const { id } = await context.params;
  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, "held_works", id);
  if (!before || before.deleted_at) return json(404, { error: "保留工事が見つかりません。" });
  const actor = await calendarActorStamp(request);
  try {
    await hideHeldWork(supabase, id, actor.deletedBy);
  } catch {
    return json(400, { error: "保留工事を削除できませんでした。" });
  }
  const units = Array.isArray(before.equipment_units)
    ? (before.equipment_units as Array<Record<string, unknown>>)
    : [];
  await recordCalendarDeletion(supabase, {
    kind: "held_work",
    targetId: id,
    relatedIds: {
      source_schedule_id: before.source_schedule_id ?? null,
      source_machine_key: before.source_machine_key ?? null,
    },
    customerName: String(before.customer_name ?? ""),
    workDate: typeof before.source_schedule_date === "string" ? before.source_schedule_date : null,
    equipment: units,
    snapshot: before,
    actor,
  });
  await auditWrite(request, {
    feature: "held_works",
    action: "delete",
    targetId: id,
    targetName: String(before?.customer_name ?? ""),
    before,
    after: null,
  });
  return json(200, { ok: true });
}
