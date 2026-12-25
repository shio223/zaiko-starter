import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isUuid } from "@/lib/bff/guard";
import { isPastScheduleDate, PAST_SCHEDULE_DELETE_MESSAGE } from "@/lib/schedule/past-delete";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";
import { loadEquipmentUnitsByScheduleIds } from "@/lib/supabase/schedule-series";
import { syncServiceRecordsAfterScheduleChange } from "@/lib/service-records/sync";
import { calendarActorStamp, recordCalendarDeletion } from "@/lib/schedule/logical-delete";

type RouteContext = { params: Promise<{ id: string }> };

async function denyDisplayDevice(request: Request) {
  try {
    const { resolveScheduleDisplayDevice } = await import("@/lib/device-auth/api-guard");
    if (await resolveScheduleDisplayDevice(request)) {
      return NextResponse.json({ error: "閲覧専用端末では変更できません。" }, { status: 403 });
    }
  } catch {
    // 判定できないときは既存の認証結果に任せる
  }
  return null;
}

export async function POST(request: Request, context: RouteContext) {
  return withBusinessIdempotency(request, "schedules/move-unit", () => postMoveUnit(request, context));
}

async function postMoveUnit(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  const denied = await denyDisplayDevice(request);
  if (denied) return denied;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: "予定が指定されていません。" }, { status: 400 });
  }

  let body: { machine_key?: unknown; schedule_changed?: unknown; schedule_changed_reason?: unknown };
  try {
    body = (await request.json()) as {
      machine_key?: unknown;
      schedule_changed?: unknown;
      schedule_changed_reason?: unknown;
    };
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }
  const machineKey = typeof body.machine_key === "string" ? body.machine_key.trim() : "";
  if (!isUuid(machineKey)) {
    return NextResponse.json({ error: "移動する機器を指定してください。" }, { status: 400 });
  }
  const hasChanged = typeof body.schedule_changed === "boolean";
  const changedReason =
    typeof body.schedule_changed_reason === "string" ? body.schedule_changed_reason.trim() : "";

  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, "schedules", id);
  if (!before || before.deleted_at) {
    return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
  }
  if (isPastScheduleDate(String(before.schedule_date ?? ""))) {
    return NextResponse.json({ error: PAST_SCHEDULE_DELETE_MESSAGE }, { status: 400 });
  }
  const beforeUnits = await loadEquipmentUnitsByScheduleIds(supabase, [id]);

  const rpcArgs: Record<string, unknown> = {
    p_schedule_id: id,
    p_machine_key: machineKey,
  };
  if (hasChanged) {
    rpcArgs.p_schedule_changed = body.schedule_changed;
    rpcArgs.p_schedule_changed_reason = body.schedule_changed ? changedReason : "";
  }
  const moved = await supabase.rpc("move_schedule_unit_to_held_work", rpcArgs);
  if (moved.error && hasChanged && /p_schedule_changed|could not find/i.test(moved.error.message ?? "")) {
    return NextResponse.json(
      {
        error:
          "保留工事への予定変更の引き継ぎ準備がまだできていません。supabase/migrations/071_held_move_unsaved_changed.sql の適用が必要です。",
      },
      { status: 503 }
    );
  }
  if (moved.error) {
    const message = moved.error.message ?? "";
    if (moved.error.code === "PGRST202" || moved.error.code === "42883" || message.includes("move_schedule_unit_to_held_work")) {
      return NextResponse.json(
        {
          error:
            "保留工事への移動準備がまだできていません。supabase/migrations/067_unit_changed_and_held_move.sql の適用が必要です。",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: message || "保留工事へ移せませんでした。" }, { status: 400 });
  }

  const heldId = typeof moved.data === "string" ? moved.data : "";
  try {
    await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: [id], request });
  } catch (syncError) {
    return NextResponse.json(
      {
        error:
          syncError instanceof Error
            ? syncError.message
            : "保留工事へ移しましたが、サービス実績の同期に失敗しました。",
        heldWorkId: heldId,
      },
      { status: 500 }
    );
  }

  const after = await snapshotRow(supabase, "schedules", id);
  const afterUnits = await loadEquipmentUnitsByScheduleIds(supabase, [id]);
  const held = heldId ? await snapshotRow(supabase, "held_works", heldId) : null;
  await auditWrite(request, {
    feature: "schedule_today",
    action: "update",
    targetId: id,
    targetName: targetNameFrom(before, ["customer_name", "site_name"]),
    before: { ...before, equipment_units: beforeUnits.bySchedule.get(id) ?? [] },
    after: {
      schedule: after,
      equipment_units: afterUnits.bySchedule.get(id) ?? [],
      held_work: held,
      moved_machine_key: machineKey,
    },
    summary: "機器を保留工事へ移動",
  });
  if (heldId) {
    await auditWrite(request, {
      feature: "held_works",
      action: "create",
      targetId: heldId,
      targetName: targetNameFrom(held, ["customer_name", "site_name"]),
      before: null,
      after: held,
      summary: "予定の機器から保留工事を作成",
    });
  }
  if (Boolean((after as { deleted_at?: string | null } | null)?.deleted_at)) {
    const actor = await calendarActorStamp(request);
    await recordCalendarDeletion(supabase, {
      kind: "schedule",
      targetId: id,
      relatedIds: { schedule_ids: [id], held_work_id: heldId, machine_key: machineKey },
      customerName: String(before.customer_name ?? ""),
      workDate: String(before.schedule_date ?? ""),
      equipment: (beforeUnits.bySchedule.get(id) ?? []) as unknown as Array<Record<string, unknown>>,
      snapshot: { schedule: before, equipment_units: beforeUnits.bySchedule.get(id) ?? [] },
      actor,
    });
  }

  return NextResponse.json(
    {
      heldWorkId: heldId,
      scheduleHidden: Boolean((after as { deleted_at?: string | null } | null)?.deleted_at) || !after,
      equipment_units: afterUnits.bySchedule.get(id) ?? [],
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
