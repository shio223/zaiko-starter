import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isIsoDate } from "@/lib/bff/guard";
import { isPastScheduleDate, PAST_SCHEDULE_DATE_MESSAGE } from "@/lib/schedule/past-delete";
import { workDatesBetween, type BusinessDayOverridesMap } from "@/lib/schedule/business-days";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import { normalizeVisitKind } from "@/lib/schedule/visit-kind";
import {
  legacyDualFromUnits,
  normalizeEquipmentUnits,
} from "@/lib/schedule/equipment-units";
import {
  assigneesForSeriesDay,
  equipmentUnitsForSeriesDay,
  type SeriesDayUnit,
} from "@/lib/schedule/series-day-assignees";
import {
  datesBetween,
  loadAssignmentMemberIds,
  loadEquipmentUnitsByScheduleIds,
  loadSeriesRows,
  readSeriesId,
  saveScheduleWithEquipmentUnits,
  SERIES_MISSING_MESSAGE,
  seriesColumnsReady,
  writeCaseOwner,
  writeRemaining,
  writeDualEquipment,
  writeEquipmentUnits,
  writeSeriesMeta,
} from "@/lib/supabase/schedule-series";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { syncServiceRecordsAfterScheduleChange } from "@/lib/service-records/sync";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";
import {
  calendarActorStamp,
  hideSchedules,
  recordCalendarDeletion,
  recordRemovedUnitsAfterSave,
  snapshotScheduleBundle,
} from "@/lib/schedule/logical-delete";

type SaveBody = {
  id?: string | null;
  schedule?: Record<string, unknown>;
  memberIds?: string[];
  seriesStart?: string;
  seriesEnd?: string;
  isTentative?: boolean;
  isRemaining?: boolean;
  syncMembersOnly?: boolean;
  applySeries?: boolean;
  caseOwner?: string | null;
  applyCaseOwner?: boolean;
  includeHolidayDates?: string[];
  equipmentName2?: string;
  inspectionType2?: string;
  equipment2MemberIds?: string[];
  applyDualEquipment?: boolean;
  /** N台機器（039）。指定時は互換列にも写す */
  equipmentUnits?: Array<{
    unit_index?: number;
    equipment_name?: string;
    machine_number?: string;
    facility_name?: string;
    inspection_type?: string;
    member_ids?: string[];
    machine_key?: string;
    schedule_changed?: boolean;
    schedule_changed_reason?: string;
  }>;
  applyEquipmentUnits?: boolean;
};

async function loadOverrides(
  supabase: ReturnType<typeof createSupabaseAdmin>,
  start: string,
  end: string
): Promise<BusinessDayOverridesMap> {
  const { data, error } = await supabase
    .from("schedule_business_day_overrides")
    .select("override_date,is_business_day,note")
    .gte("override_date", start)
    .lte("override_date", end);
  if (error) {
    const missing =
      error.code === "42P01" ||
      error.code === "PGRST205" ||
      error.message.includes("does not exist");
    if (missing) return {};
    throw new Error(error.message);
  }
  const map: BusinessDayOverridesMap = {};
  for (const row of data ?? []) {
    const item = row as {
      override_date: string;
      is_business_day: boolean;
      note: string | null;
    };
    map[item.override_date] = {
      override_date: item.override_date,
      is_business_day: Boolean(item.is_business_day),
      note: item.note ?? "",
    };
  }
  return map;
}

export async function POST(request: Request) {
  return withBusinessIdempotency(request, "schedules/save", () => postScheduleSave(request));
}

async function postScheduleSave(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: SaveBody;
  try {
    body = (await request.json()) as SaveBody;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.schedule || !Array.isArray(body.memberIds)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const snapshotScheduleWithUnits = async (id: string) => {
    const row = await snapshotRow(supabase, "schedules", id);
    if (!row) return null;
    try {
      const loaded = await loadEquipmentUnitsByScheduleIds(supabase, [id]);
      return { ...row, equipment_units: loaded.bySchedule.get(id) ?? [] };
    } catch {
      return row;
    }
  };
  const beforeSave = body.id ? await snapshotScheduleWithUnits(body.id) : null;
  const beforeUnitsById = new Map<string, Array<Record<string, unknown>>>();
  if (body.id) {
    const seriesBefore = (await seriesColumnsReady(supabase)) ? await loadSeriesRows(supabase, body.id) : [];
    const beforeIds = seriesBefore.length > 0 ? seriesBefore.map((row) => row.id) : [body.id];
    const loadedBefore = await loadEquipmentUnitsByScheduleIds(supabase, beforeIds);
    for (const beforeId of beforeIds) {
      beforeUnitsById.set(
        beforeId,
        (loadedBefore.bySchedule.get(beforeId) ?? []) as unknown as Array<Record<string, unknown>>
      );
    }
  }
  const visit = String(body.schedule.entry_type ?? "visit") === "visit";
  const submittedUnits = body.applyEquipmentUnits
    ? normalizeEquipmentUnits(body.equipmentUnits ?? [])
    : [];

  if (body.id) {
    const current = await supabase
      .from("schedules")
      .select("id,schedule_date,deleted_at")
      .eq("id", body.id)
      .maybeSingle();
    if (current.error && /deleted_at/.test(current.error.message ?? "")) {
      const fallback = await supabase.from("schedules").select("id,schedule_date").eq("id", body.id).maybeSingle();
      if (fallback.error) {
        return NextResponse.json({ error: fallback.error.message }, { status: 400 });
      }
      if (!fallback.data) {
        return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
      }
    } else if (current.error) {
      return NextResponse.json({ error: current.error.message }, { status: 400 });
    } else if (!current.data || (current.data as { deleted_at?: string | null }).deleted_at) {
      return NextResponse.json({ error: "予定が見つかりません。" }, { status: 404 });
    }
    const currentDate = String(
      ((current.data as { schedule_date?: string } | null)?.schedule_date ??
        (beforeSave as { schedule_date?: string } | null)?.schedule_date ??
        "")
    );
    const nextDate = String(body.schedule.schedule_date ?? "");
    if (isPastScheduleDate(currentDate) && nextDate && nextDate !== currentDate) {
      return NextResponse.json({ error: PAST_SCHEDULE_DATE_MESSAGE }, { status: 400 });
    }
  }

  const loadLegacyUnits = async (ids: string[]) => {
    const map = new Map<string, SeriesDayUnit[]>();
    if (ids.length === 0) return map;
    const { data, error } = await supabase
      .from("schedules")
      .select(
        "id,equipment_name,inspection_type,equipment_name_2,inspection_type_2,equipment2_member_ids"
      )
      .in("id", ids);
    if (error || !data) return map;
    for (const row of data as Array<Record<string, unknown>>) {
      const id = String(row.id ?? "");
      if (!id) continue;
      const units: SeriesDayUnit[] = [
        {
          unit_index: 1,
          equipment_name: String(row.equipment_name ?? ""),
          inspection_type: String(row.inspection_type ?? ""),
          member_ids: [],
        },
      ];
      const name2 = String(row.equipment_name_2 ?? "").trim();
      if (name2) {
        const members = Array.isArray(row.equipment2_member_ids)
          ? row.equipment2_member_ids.filter((member): member is string => typeof member === "string")
          : [];
        units.push({
          unit_index: 2,
          equipment_name: name2,
          inspection_type: String(row.inspection_type_2 ?? ""),
          member_ids: members,
        });
      }
      map.set(id, units);
    }
    return map;
  };

  const unitsForExistingDay = (
    id: string,
    loaded: Map<string, SeriesDayUnit[]>,
    legacy: Map<string, SeriesDayUnit[]>
  ): SeriesDayUnit[] => {
    const fromTable = loaded.get(id) ?? [];
    if (fromTable.length > 0) return fromTable;
    return legacy.get(id) ?? [];
  };

  /** 機器 units を本体と同じトランザクションで書く（可能なら）。戻り値 equipmentEmbedded=true なら後段の persistEquipment 不要 */
  const saveOne = async (
    id: string | null,
    schedule: Record<string, unknown>,
    memberIds: string[],
    units: SeriesDayUnit[] | null
  ): Promise<{ id: string; equipmentEmbedded: boolean }> => {
    if (units && body.applyEquipmentUnits && !body.syncMembersOnly) {
      const combined = await saveScheduleWithEquipmentUnits(
        supabase,
        id,
        schedule,
        memberIds,
        units
      );
      if (combined.status === "ok") {
        return { id: combined.id, equipmentEmbedded: true };
      }
      // 039 未適用: 従来 save_schedule + 後段 dual へ
    }
    const { data, error } = await supabase.rpc("save_schedule", {
      p_id: id,
      p_schedule: schedule,
      p_member_ids: memberIds,
    });
    if (error) {
      const failure = new Error(error.message) as Error & { code?: string };
      failure.code = error.code;
      throw failure;
    }
    return { id: data as string, equipmentEmbedded: false };
  };

  const persistRemaining = async (ids: string[]) => {
    if (body.syncMembersOnly || body.isRemaining === undefined) return;
    const written = await writeRemaining(supabase, ids, Boolean(body.isRemaining));
    if (written === "missing" && body.isRemaining) {
      throw new Error(
        "残を保存する準備がまだできていません。supabase/migrations/044_held_works_sales_complete_remaining.sql を適用してください。"
      );
    }
  };

  const persistCaseOwner = async (ids: string[]) => {
    if (!body.applyCaseOwner || body.syncMembersOnly) return;
    const owner = normalizeCaseOwner(body.caseOwner);
    const written = await writeCaseOwner(supabase, ids, owner);
    if (written === "missing" && owner) {
      throw new Error("案件担当者を保存する準備がまだできていません。");
    }
  };

  const persistVisitKind = async (ids: string[]) => {
    if (body.syncMembersOnly || ids.length === 0) return;
    const kind = visit ? normalizeVisitKind(body.schedule?.visit_kind) : "customer";
    const written = await supabase.from("schedules").update({ visit_kind: kind }).in("id", ids);
    if (written.error) {
      const missing =
        written.error.code === "42703" || (written.error.message ?? "").includes("visit_kind");
      if (missing && kind === "customer") return;
      if (missing) {
        throw new Error(
          "納品・巡回を保存する準備がまだできていません。supabase/migrations/061_schedule_changed_reason_and_visit_kind.sql の適用が必要です。"
        );
      }
      throw new Error(written.error.message);
    }
  };

  const persistEquipment = async (ids: string[]) => {
    if (body.syncMembersOnly) return;

    if (body.applyEquipmentUnits) {
      const units = normalizeEquipmentUnits(body.equipmentUnits ?? []);
      // RPC が互換列 *_2 も同一トランザクションで同期する
      const unitsWritten = await writeEquipmentUnits(supabase, ids, units);
      if (unitsWritten === "ok") return;
      if (units.length > 2) {
        throw new Error(
          "3台以上の機器を保存するには supabase/migrations/039_schedule_equipment_units.sql の適用が必要です。"
        );
      }
      // 039 未適用時は従来どおり 1〜2 台を互換列のみへ
      const legacy = legacyDualFromUnits(units);
      const dualWritten = await writeDualEquipment(supabase, ids, {
        equipment_name_2: legacy.equipment_name_2,
        inspection_type_2: legacy.inspection_type_2,
        equipment2_member_ids: legacy.equipment2_member_ids,
      });
      if (dualWritten === "missing" && legacy.equipment_name_2) {
        throw new Error(
          "2台目の機器を保存する準備がまだできていません。supabase/migrations/034_business_days_and_dual_equipment.sql を適用してください。"
        );
      }
      return;
    }

    if (!body.applyDualEquipment) return;
    const equipment2 = typeof body.equipmentName2 === "string" ? body.equipmentName2.trim() : "";
    const inspection2 =
      typeof body.inspectionType2 === "string" ? body.inspectionType2.trim() : "";
    const memberIds2 = Array.isArray(body.equipment2MemberIds)
      ? [...new Set(body.equipment2MemberIds.filter((id) => typeof id === "string" && id))]
      : [];
    const written = await writeDualEquipment(supabase, ids, {
      equipment_name_2: equipment2,
      inspection_type_2: equipment2 ? inspection2 : "",
      equipment2_member_ids: equipment2 ? memberIds2 : [],
    });
    if (written === "missing" && equipment2) {
      throw new Error(
        "2台目の機器を保存する準備がまだできていません。supabase/migrations/034_business_days_and_dual_equipment.sql を適用してください。"
      );
    }
    const schedulePayload = body.schedule ?? {};
    const unit1Name =
      typeof schedulePayload.equipment_name === "string" ? schedulePayload.equipment_name.trim() : "";
    const unit1Type =
      typeof schedulePayload.inspection_type === "string"
        ? schedulePayload.inspection_type.trim()
        : "";
    const syncUnits = normalizeEquipmentUnits([
      { equipment_name: unit1Name, inspection_type: unit1Type, member_ids: [] },
      ...(equipment2
        ? [{ equipment_name: equipment2, inspection_type: inspection2, member_ids: memberIds2 }]
        : []),
    ]);
    await writeEquipmentUnits(supabase, ids, syncUnits);
  };

  const syncEquipmentToIds = async (
    ids: string[],
    alreadyEmbeddedId: string | null
  ) => {
    if (body.syncMembersOnly) return;
    if (alreadyEmbeddedId && body.applyEquipmentUnits) {
      const siblings = ids.filter((id) => id !== alreadyEmbeddedId);
      if (siblings.length === 0) return;
      const units = normalizeEquipmentUnits(body.equipmentUnits ?? []);
      const written = await writeEquipmentUnits(supabase, siblings, units);
      if (written === "missing" && units.length > 2) {
        throw new Error(
          "3台以上の機器を保存するには supabase/migrations/039_schedule_equipment_units.sql の適用が必要です。"
        );
      }
      if (written === "missing") {
        await persistEquipment(siblings);
      }
      return;
    }
    await persistEquipment(ids);
  };

  try {
    if (body.syncMembersOnly || !body.applySeries) {
      const savedOne = await saveOne(
        body.id ?? null,
        body.schedule,
        body.memberIds ?? [],
        body.applyEquipmentUnits ? submittedUnits : null
      );
      const id = savedOne.id;
      const seriesRows = (await seriesColumnsReady(supabase)) ? await loadSeriesRows(supabase, id) : [];
      const ids = seriesRows.length > 0 ? seriesRows.map((row) => row.id) : [id];
      if (!body.syncMembersOnly) {
        await persistCaseOwner(ids);
        await persistVisitKind([id]);
        if (ids.length <= 1 || !body.applyEquipmentUnits) {
          await syncEquipmentToIds(ids, savedOne.equipmentEmbedded ? id : null);
        } else {
          const loaded = await loadEquipmentUnitsByScheduleIds(supabase, ids);
          const legacy = await loadLegacyUnits(ids);
          for (const siblingId of ids) {
            if (siblingId === id && savedOne.equipmentEmbedded) continue;
            const units = equipmentUnitsForSeriesDay({
              visit,
              sameDate: true,
              anchor: siblingId === id,
              submitted: submittedUnits,
              existingUnits: unitsForExistingDay(siblingId, loaded.bySchedule, legacy),
            });
            const written = await writeEquipmentUnits(supabase, [siblingId], units);
            if (written === "missing") {
              await persistEquipment([siblingId]);
            }
          }
        }
      }
      await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: ids, request });
      if (body.id && body.applyEquipmentUnits && !body.syncMembersOnly) {
        await recordRemovedUnitsAfterSave(
          supabase,
          ids,
          beforeUnitsById,
          await calendarActorStamp(request)
        );
      }
      const after = await snapshotScheduleWithUnits(id);
      await auditWrite(request, {
        feature: "schedule_today",
        action: body.id ? "update" : "create",
        targetId: id,
        targetName: targetNameFrom(after, ["customer_name", "site_name"]),
        before: beforeSave,
        after: { id, savedIds: ids, schedule: after },
        summary: `予定保存: ${ids.length}件`,
      });
      return NextResponse.json({ id }, { headers: { "Cache-Control": "no-store" } });
    }

    const start = isIsoDate(body.seriesStart) ? body.seriesStart : String(body.schedule.schedule_date ?? "");
    const end = isIsoDate(body.seriesEnd) ? body.seriesEnd : start;
    const includeHolidays = Array.isArray(body.includeHolidayDates)
      ? body.includeHolidayDates.filter((date) => isIsoDate(date))
      : [];

    let dates: string[] | null = null;
    if (isIsoDate(start) && isIsoDate(end)) {
      const overrides = await loadOverrides(supabase, start, end);
      dates = workDatesBetween(start, end, overrides, includeHolidays);
      // 営業日テーブル未適用でも既定ルールで動く。1日予定で休日だけ選んだ場合は従来どおりその日を残す。
      if (dates && dates.length === 0 && start === end) {
        dates = [start];
      }
      if (!dates) {
        dates = datesBetween(start, end);
      }
    }

    if (!dates || dates.length === 0) {
      return NextResponse.json(
        {
          error:
            "開始日と終了日を確認してください。期間内に作業日（営業日）がありません。休日を作業日に含めるか、期間を見直してください。期間の作業日は31日以内です。",
        },
        { status: 400 }
      );
    }

    const wantsSeries = dates.length > 1 || Boolean(body.isTentative) || Boolean(body.id);
    const ready = await seriesColumnsReady(supabase);
    if (!ready) {
      if (dates.length > 1 || body.isTentative) {
        return NextResponse.json({ error: SERIES_MISSING_MESSAGE }, { status: 503 });
      }
      const savedOne = await saveOne(
        body.id ?? null,
        {
          ...body.schedule,
          schedule_date: dates[0],
        },
        body.memberIds ?? [],
        body.applyEquipmentUnits ? submittedUnits : null
      );
      await persistCaseOwner([savedOne.id]);
      await persistRemaining([savedOne.id]);
      await persistVisitKind([savedOne.id]);
      await syncEquipmentToIds([savedOne.id], savedOne.equipmentEmbedded ? savedOne.id : null);
      await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: [savedOne.id], request });
      const after = await snapshotScheduleWithUnits(savedOne.id);
      if (body.id && body.applyEquipmentUnits) {
        await recordRemovedUnitsAfterSave(
          supabase,
          [savedOne.id],
          beforeUnitsById,
          await calendarActorStamp(request)
        );
      }
      await auditWrite(request, {
        feature: "schedule_today",
        action: body.id ? "update" : "create",
        targetId: savedOne.id,
        targetName: targetNameFrom(after, ["customer_name", "site_name"]),
        before: beforeSave,
        after: { id: savedOne.id, savedIds: [savedOne.id], schedule: after },
        summary: "予定保存: 1件",
      });
      return NextResponse.json({ id: savedOne.id }, { headers: { "Cache-Control": "no-store" } });
    }

    if (!wantsSeries && dates.length === 1 && !body.id) {
      const savedOne = await saveOne(
        null,
        { ...body.schedule, schedule_date: dates[0] },
        body.memberIds ?? [],
        body.applyEquipmentUnits ? submittedUnits : null
      );
      await writeSeriesMeta(supabase, [{ id: savedOne.id, date: dates[0] }], start, end, false);
      await persistCaseOwner([savedOne.id]);
      await persistRemaining([savedOne.id]);
      await persistVisitKind([savedOne.id]);
      await syncEquipmentToIds([savedOne.id], savedOne.equipmentEmbedded ? savedOne.id : null);
      await syncServiceRecordsAfterScheduleChange(supabase, { savedIds: [savedOne.id], request });
      const after = await snapshotScheduleWithUnits(savedOne.id);
      await auditWrite(request, {
        feature: "schedule_today",
        action: "create",
        targetId: savedOne.id,
        targetName: targetNameFrom(after, ["customer_name", "site_name"]),
        before: null,
        after: { id: savedOne.id, savedIds: [savedOne.id], schedule: after },
        summary: "予定保存: 1件",
      });
      return NextResponse.json({ id: savedOne.id }, { headers: { "Cache-Control": "no-store" } });
    }

    const existing = body.id ? await loadSeriesRows(supabase, body.id) : [];
    const existingSeriesId = body.id ? await readSeriesId(supabase, body.id) : null;
    const existingIds = new Set(existing.map((row) => row.id));
    const byDate = new Map(existing.map((row) => [row.schedule_date, row]));
    const used = new Set<string>();
    const saved: { id: string; date: string }[] = [];
    const assignmentMap = await loadAssignmentMemberIds(
      supabase,
      existing.map((row) => row.id)
    );
    const existingUnitLoad = await loadEquipmentUnitsByScheduleIds(
      supabase,
      existing.map((row) => row.id)
    );
    const legacyUnits = await loadLegacyUnits(existing.map((row) => row.id));
    let allEquipmentEmbedded = body.applyEquipmentUnits === true;
    let failedDate: string | null = null;

    const finalizeSeries = async (rows: { id: string; date: string }[]) => {
      // series_start/end は利用者が選んだ暦日の範囲。series_length は作業日数。
      await writeSeriesMeta(
        supabase,
        rows,
        start,
        end,
        Boolean(body.isTentative),
        existingSeriesId
      );
      await persistCaseOwner(rows.map((row) => row.id));
      await persistRemaining(rows.map((row) => row.id));
      await persistVisitKind(rows.map((row) => row.id));
      if (existingSeriesId) {
        const marked = await supabase
          .from("schedules")
          .select("id")
          .eq("series_id", existingSeriesId)
          .eq("sales_completed", true)
          .limit(1);
        if (!marked.error && (marked.data ?? []).length > 0) {
          await supabase
            .from("schedules")
            .update({ sales_completed: true, sales_none: false })
            .in(
              "id",
              rows.map((row) => row.id)
            );
        } else {
          const none = await supabase
            .from("schedules")
            .select("id")
            .eq("series_id", existingSeriesId)
            .eq("sales_none", true)
            .limit(1);
          if (!none.error && (none.data ?? []).length > 0) {
            await supabase
              .from("schedules")
              .update({ sales_completed: false, sales_none: true })
              .in(
                "id",
                rows.map((row) => row.id)
              );
          }
        }
      }
      if (!allEquipmentEmbedded && !body.applyEquipmentUnits) {
        await persistEquipment(rows.map((row) => row.id));
      }
    };

    try {
      for (const date of dates) {
        failedDate = date;
        const sameDayRow = byDate.get(date);
        const reusable =
          sameDayRow && !used.has(sameDayRow.id)
            ? sameDayRow
            : existing.find(
                (row) =>
                  !used.has(row.id) &&
                  !dates.includes(row.schedule_date) &&
                  !isPastScheduleDate(row.schedule_date)
              );
        const keepsAssignees = Boolean(reusable && reusable.schedule_date === date);
        const anchor = Boolean(body.id && reusable && reusable.id === body.id && keepsAssignees);
        const memberIds = assigneesForSeriesDay({
          visit,
          sameDate: keepsAssignees,
          anchor,
          submittedMemberIds: body.memberIds ?? [],
          existingMemberIds: reusable ? assignmentMap.get(reusable.id) ?? [] : [],
        });
        const dayUnits = body.applyEquipmentUnits
          ? equipmentUnitsForSeriesDay({
              visit,
              sameDate: keepsAssignees,
              anchor,
              submitted: submittedUnits,
              existingUnits: reusable
                ? unitsForExistingDay(reusable.id, existingUnitLoad.bySchedule, legacyUnits)
                : [],
            })
          : null;
        const payload: Record<string, unknown> = { ...body.schedule, schedule_date: date };
        if (dayUnits && keepsAssignees && !anchor) {
          const first = dayUnits.find((unit) => unit.unit_index === 1);
          const second = dayUnits.find((unit) => unit.unit_index === 2);
          payload.equipment_name = first?.equipment_name ?? "";
          payload.inspection_type = first?.inspection_type ?? "";
          payload.equipment_name_2 = second?.equipment_name ?? "";
          payload.inspection_type_2 = second?.inspection_type ?? "";
          payload.equipment2_member_ids = second?.member_ids ?? [];
        }
        const savedOne = await saveOne(reusable ? reusable.id : null, payload, memberIds, dayUnits);
        used.add(savedOne.id);
        saved.push({ id: savedOne.id, date });
        allEquipmentEmbedded = allEquipmentEmbedded && savedOne.equipmentEmbedded;
      }
      failedDate = null;
    } catch (error) {
      // 途中失敗: 登録済み日は残しシリーズ化。再試行時は body.id / series で日付再利用し重複しない。
      if (saved.length > 0) {
        try {
          await finalizeSeries(saved);
        } catch {
          // 本体の失敗理由を優先して返す
        }
        await syncServiceRecordsAfterScheduleChange(supabase, {
          savedIds: saved.map((row) => row.id),
          request,
        });
        const savedDates = saved.map((row) => row.date);
        const failed = failedDate ?? "不明";
        const message =
          `複数日の登録が途中で失敗しました。登録済み: ${savedDates.join("、")}。` +
          `失敗した日付: ${failed}。` +
          `もう一度保存すると登録済みの日は更新のみで、同じ日の重複登録はしません。` +
          (error instanceof Error && error.message ? `（原因: ${error.message}）` : "");
        const partial = new Error(message) as Error & {
          code?: string;
          savedDates?: string[];
          failedDate?: string;
          id?: string;
        };
        partial.code = "SERIES_PARTIAL";
        partial.savedDates = savedDates;
        partial.failedDate = failed;
        partial.id = saved[0]?.id;
        throw partial;
      }
      throw error;
    }

    const staleRows = existing.filter((row) => !used.has(row.id));
    const stale = staleRows.filter((row) => !isPastScheduleDate(row.schedule_date)).map((row) => row.id);
    const keptPast = staleRows.filter((row) => isPastScheduleDate(row.schedule_date));
    const actor = await calendarActorStamp(request);
    if (stale.length > 0) {
      const staleSnapshots = [];
      for (const staleId of stale) {
        staleSnapshots.push(await snapshotScheduleBundle(supabase, staleId));
      }
      try {
        await hideSchedules(supabase, stale, actor.deletedBy);
      } catch (hideError) {
        return NextResponse.json(
          { error: hideError instanceof Error ? hideError.message : "対象日を外せませんでした。" },
          { status: 400 }
        );
      }
      const firstStale = staleSnapshots[0]?.schedule as Record<string, unknown> | undefined;
      await recordCalendarDeletion(supabase, {
        kind: "series_day",
        targetId: stale[0],
        relatedIds: { schedule_ids: stale },
        customerName: String(firstStale?.customer_name ?? ""),
        workDate: String(firstStale?.schedule_date ?? ""),
        equipment: ((staleSnapshots[0]?.equipment_units as Array<Record<string, unknown>>) ?? []),
        snapshot: { ids: stale, rows: staleSnapshots },
        actor,
      });
    }
    if (keptPast.length > 0) {
      for (const row of keptPast) {
        saved.push({ id: row.id, date: row.schedule_date });
      }
      saved.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    }

    await finalizeSeries(saved);

    const kept = saved.find((row) => existingIds.has(row.id)) ?? saved[0];
    await syncServiceRecordsAfterScheduleChange(supabase, {
      savedIds: [...saved.map((row) => row.id), ...stale],
      request,
    });
    if (body.applyEquipmentUnits) {
      await recordRemovedUnitsAfterSave(
        supabase,
        saved.map((row) => row.id),
        beforeUnitsById.size > 0
          ? beforeUnitsById
          : new Map(
              [...existingUnitLoad.bySchedule.entries()].map(([scheduleId, units]) => [
                scheduleId,
                units as unknown as Array<Record<string, unknown>>,
              ])
            ),
        actor
      );
    }
    const savedIds = saved.map((row) => row.id);
    const primaryId = kept?.id ?? saved[0]?.id ?? "";
    const after = primaryId ? await snapshotScheduleWithUnits(primaryId) : null;
    await auditWrite(request, {
      feature: "schedule_today",
      action: body.id ? "update" : "create",
      targetId: primaryId || null,
      targetName: targetNameFrom(after, ["customer_name", "site_name"]),
      before: beforeSave,
      after: { id: primaryId, savedIds, removedIds: stale, schedule: after },
      summary: `予定保存: ${savedIds.length}件`,
    });
    return NextResponse.json({ id: kept?.id ?? saved[0]?.id }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const err = error as Error & {
      code?: string;
      savedDates?: string[];
      failedDate?: string;
      id?: string;
    };
    const message = error instanceof Error ? error.message : "保存できませんでした。";
    return NextResponse.json(
      {
        error: message,
        code: err.code,
        ...(Array.isArray(err.savedDates) ? { savedDates: err.savedDates } : {}),
        ...(typeof err.failedDate === "string" ? { failedDate: err.failedDate } : {}),
        ...(typeof err.id === "string" ? { id: err.id } : {}),
      },
      { status: 400 }
    );
  }
}
