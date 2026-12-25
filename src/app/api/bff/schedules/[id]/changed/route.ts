import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isUuid } from "@/lib/bff/guard";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";
import { loadEquipmentUnitsByScheduleIds } from "@/lib/supabase/schedule-series";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: "予定が指定されていません。" }, { status: 400 });
  }

  let body: {
    schedule_changed?: boolean;
    schedule_changed_reason?: unknown;
    machine_key?: unknown;
    unit_index?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }
  if (typeof body.schedule_changed !== "boolean") {
    return NextResponse.json({ error: "予定変更の指定を確認してください。" }, { status: 400 });
  }
  const reason =
    typeof body.schedule_changed_reason === "string" ? body.schedule_changed_reason.trim() : "";
  const machineKey = typeof body.machine_key === "string" ? body.machine_key.trim() : "";
  const unitIndex = Number(body.unit_index);

  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, "schedules", id);
  if (!before || before.deleted_at) {
    return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
  }
  const beforeUnits = await loadEquipmentUnitsByScheduleIds(supabase, [id]);
  if (machineKey || Number.isInteger(unitIndex)) {
    let query = supabase
      .from("schedule_equipment_units")
      .update({
        schedule_changed: body.schedule_changed,
        schedule_changed_reason: body.schedule_changed ? reason : "",
      })
      .eq("schedule_id", id)
      .is("moved_at", null)
      .is("deleted_at", null);
    if (machineKey) {
      if (!isUuid(machineKey)) {
        return NextResponse.json({ error: "機器が指定されていません。" }, { status: 400 });
      }
      query = query.eq("machine_key", machineKey);
    } else {
      query = query.eq("unit_index", unitIndex);
    }
    let unitUpdated = await query
      .select("id,unit_index,machine_key,schedule_changed,schedule_changed_reason")
      .maybeSingle();
    if (unitUpdated.error && /deleted_at/.test(unitUpdated.error.message ?? "")) {
      let fallbackQuery = supabase
        .from("schedule_equipment_units")
        .update({
          schedule_changed: body.schedule_changed,
          schedule_changed_reason: body.schedule_changed ? reason : "",
        })
        .eq("schedule_id", id)
        .is("moved_at", null);
      fallbackQuery = machineKey
        ? fallbackQuery.eq("machine_key", machineKey)
        : fallbackQuery.eq("unit_index", unitIndex);
      unitUpdated = await fallbackQuery
        .select("id,unit_index,machine_key,schedule_changed,schedule_changed_reason")
        .maybeSingle();
    }
    if (unitUpdated.error) {
      const message = unitUpdated.error.message ?? "";
      if (unitUpdated.error.code === "42703" || /schedule_changed|moved_at/.test(message)) {
        return NextResponse.json(
          {
            error:
              "機器単位の予定変更を保存する準備がまだできていません。supabase/migrations/067_unit_changed_and_held_move.sql の適用が必要です。",
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: message || "予定変更を保存できませんでした。" }, { status: 400 });
    }
    if (!unitUpdated.data) {
      return NextResponse.json({ error: "対象の機器が見つかりません。" }, { status: 404 });
    }

    const loaded = await loadEquipmentUnitsByScheduleIds(supabase, [id]);
    const units = loaded.bySchedule.get(id) ?? [];
    const anyChanged = units.some((unit) => unit.schedule_changed);
    const firstReason = units.find((unit) => unit.schedule_changed)?.schedule_changed_reason ?? "";
    await supabase
      .from("schedules")
      .update({
        schedule_changed: anyChanged,
        schedule_changed_reason: anyChanged ? firstReason : "",
      })
      .eq("id", id);

    const after = await snapshotRow(supabase, "schedules", id);
    const afterUnits = await loadEquipmentUnitsByScheduleIds(supabase, [id]);
    await auditWrite(request, {
      feature: "schedule_today",
      action: "update",
      targetId: id,
      targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
      before: { ...before, equipment_units: beforeUnits.bySchedule.get(id) ?? [] },
      after: { ...(after ?? before), equipment_units: afterUnits.bySchedule.get(id) ?? [] },
      summary: body.schedule_changed ? "機器の予定変更あり" : "機器の予定変更なし",
    });
    return NextResponse.json(
      {
        data: {
          id,
          schedule_changed: anyChanged,
          schedule_changed_reason: anyChanged ? firstReason : "",
          unit: unitUpdated.data,
          equipment_units: afterUnits.bySchedule.get(id) ?? [],
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const patch = {
    schedule_changed: body.schedule_changed,
    schedule_changed_reason: body.schedule_changed ? reason : "",
  };
  let updated = await supabase
    .from("schedules")
    .update(patch)
    .eq("id", id)
    .select("id,schedule_changed,schedule_changed_reason,schedule_date,inspection_type")
    .maybeSingle();
  if (updated.error && (updated.error.message ?? "").includes("schedule_changed_reason")) {
    updated = await supabase
      .from("schedules")
      .update({ schedule_changed: body.schedule_changed })
      .eq("id", id)
      .select("id,schedule_changed,schedule_date,inspection_type")
      .maybeSingle();
  }
  if (updated.error) {
    const message = updated.error.message ?? "";
    if (updated.error.code === "42703" || message.includes("schedule_changed")) {
      return NextResponse.json(
        {
          error:
            "予定変更を保存する準備がまだできていません。supabase/migrations/059_schedule_machine_number_and_changed.sql の適用が必要です。",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: message || "予定変更を保存できませんでした。" }, { status: 400 });
  }
  if (!updated.data) {
    return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
  }
  const after = await snapshotRow(supabase, "schedules", id);
  await auditWrite(request, {
    feature: "schedule_today",
    action: "update",
    targetId: id,
    targetName: targetNameFrom(after ?? before, ["customer_name", "site_name"]),
    before,
    after: after ?? updated.data,
    summary: body.schedule_changed ? "予定変更あり" : "予定変更なし",
  });
  return NextResponse.json(
    {
      data: {
        ...updated.data,
        schedule_changed_reason: String(
          (updated.data as { schedule_changed_reason?: string }).schedule_changed_reason ?? ""
        ),
      },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
