import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingDbObject } from "@/lib/bff/guard";
import { categoryFromWorkContent } from "@/lib/service-records/constants";
import { categoryFromVisitKind, normalizeVisitKind } from "@/lib/schedule/visit-kind";
import { companyNameOf, hasManualServiceInput } from "@/lib/service-records/types";
import { isExcelOfficialDate } from "@/lib/service-records/windows";
import { isPastScheduleDate } from "@/lib/schedule/past-delete";
import { auditWrite } from "@/lib/operation-log/hooks";
import { recordAutoSync, snapshotRow, targetNameFrom } from "@/lib/operation-log/record";
import { valuesEqual } from "@/lib/operation-log/sanitize";

type SyncLogOptions = {
  request?: Request;
  /** 手動再実行は device/admin。予定保存後の自動同期は auto_sync */
  trigger?: "auto" | "manual";
};

type SyncChange = {
  id: string;
  targetName: string;
  action: "create" | "update" | "delete";
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

type SyncLogContext = {
  request?: Request;
  trigger: "auto" | "manual";
  changes: SyncChange[];
};

function logContext(options?: SyncLogOptions): SyncLogContext {
  return {
    request: options?.request,
    trigger: options?.trigger ?? "auto",
    changes: [],
  };
}

async function snapshotRecord(
  supabase: SupabaseClient,
  id: string
): Promise<Record<string, unknown> | null> {
  return snapshotRow(supabase, "service_records", id);
}

function rememberChange(ctx: SyncLogContext | undefined, change: SyncChange) {
  if (!ctx) return;
  ctx.changes.push(change);
}

async function flushSyncLogs(ctx: SyncLogContext): Promise<void> {
  ctx.changes = ctx.changes.filter(
    (change) => change.action === "create" || !valuesEqual(change.before, change.after)
  );
  if (ctx.changes.length === 0) return;
  const details = ctx.changes.map((change) => ({
    targetId: change.id,
    targetName: change.targetName,
    action: change.action,
    before: change.before,
    after: change.after,
  }));
  const first = ctx.changes[0];
  const payload = {
    request: ctx.request,
    feature: "service_records" as const,
    action: "sync" as const,
    targetId: ctx.changes.length === 1 ? first.id : null,
    targetName:
      ctx.changes.length === 1
        ? first.targetName
        : `サービス実績 ${ctx.changes.length}件`,
    before: ctx.changes.length === 1 ? first.before : null,
    after:
      ctx.changes.length === 1
        ? first.after
        : { count: ctx.changes.length, ids: ctx.changes.map((item) => item.id) },
    summary: `サービス実績の同期: ${ctx.changes.length}件`,
    details,
  };
  try {
    if (ctx.trigger === "manual" && ctx.request) {
      await auditWrite(ctx.request, payload);
    } else {
      await recordAutoSync(payload);
    }
  } catch (error) {
    console.error("service record sync log", error);
  }
}

type JobKind = "schedule" | "emergency" | "schedule_gone" | "emergency_gone";

type UnitRow = {
  machine_key: string;
  unit_index: number;
  equipment_name: string;
  machine_number?: string;
  facility_name?: string;
  inspection_type: string;
  member_ids: string[] | null;
  moved_at?: string | null;
  deleted_at?: string | null;
};

type RecordRow = {
  id: string;
  machine_key: string | null;
  machine_number: string;
  customer_contact: string;
  work_hours: string;
  report_status: string;
  spass_status: string;
  slip_number: string;
  slip_mark?: string;
  notes: string;
  category_manual: boolean;
  work_content_manual?: boolean;
  machine_number_manual?: boolean;
  facility_name_manual?: boolean;
  workers_manual?: boolean;
  record_status: string;
};

function missing(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return isMissingDbObject({ message: error.message ?? "", code: error.code });
}

async function hideOfficialCalendarRecords(
  supabase: SupabaseClient,
  match: { schedule_id?: string; emergency_id?: string },
  ctx?: SyncLogContext
): Promise<void> {
  let selectQuery = supabase
    .from("service_records")
    .select("id,company_name,record_status")
    .in("source_kind", ["visit", "emergency"])
    .eq("record_status", "active")
    .lte("work_date", "2026-12-23");
  if (match.schedule_id) {
    selectQuery = selectQuery.eq("schedule_id", match.schedule_id).eq("source_kind", "visit");
  }
  if (match.emergency_id) {
    selectQuery = selectQuery.eq("emergency_id", match.emergency_id).eq("source_kind", "emergency");
  }
  const existing = ctx ? await selectQuery : { data: [], error: null };
  if (existing.error) throw new Error(existing.error.message);
  const befores = new Map<string, Record<string, unknown> | null>();
  if (ctx) {
    for (const row of (existing.data ?? []) as Array<{ id: string }>) {
      befores.set(row.id, await snapshotRecord(supabase, row.id));
    }
  }

  let query = supabase
    .from("service_records")
    .update({ record_status: "hidden" })
    .in("source_kind", ["visit", "emergency"])
    .eq("record_status", "active")
    .lte("work_date", "2026-12-23");
  if (match.schedule_id) query = query.eq("schedule_id", match.schedule_id).eq("source_kind", "visit");
  if (match.emergency_id) {
    query = query.eq("emergency_id", match.emergency_id).eq("source_kind", "emergency");
  }
  const updated = await query;
  if (updated.error) throw new Error(updated.error.message);
  if (ctx) {
    for (const [id, before] of befores) {
      const after = await snapshotRecord(supabase, id);
      rememberChange(ctx, {
        id,
        targetName: targetNameFrom(after ?? before, ["company_name", "site_name", "customer_name"]),
        action: "update",
        before,
        after,
      });
    }
  }
}

async function memberNames(
  supabase: SupabaseClient,
  ids: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return map;
  const { data, error } = await supabase.from("schedule_members").select("id,name").in("id", unique);
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    const item = row as { id: string; name: string };
    map.set(item.id, item.name);
  }
  return map;
}

function namesOf(ids: string[], names: Map<string, string>): string {
  return ids.map((id) => names.get(id) ?? "").filter(Boolean).join("、");
}

async function markGone(
  supabase: SupabaseClient,
  match: { schedule_id?: string; emergency_id?: string; machine_key?: string },
  ctx?: SyncLogContext
): Promise<void> {
  const selectLocked =
    "id,machine_key,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,slip_mark,notes,category_manual,facility_name_manual,record_status,work_date,source_kind,import_locked";
  const selectBase =
    "id,machine_key,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,slip_mark,notes,category_manual,facility_name_manual,record_status,work_date,source_kind";
  const run = (columns: string) => {
    let query = supabase.from("service_records").select(columns);
    if (match.schedule_id) query = query.eq("schedule_id", match.schedule_id).eq("source_kind", "visit");
    query = query.neq("source_kind", "import");
    if (match.emergency_id) {
      query = query.eq("emergency_id", match.emergency_id).eq("source_kind", "emergency");
    }
    if (match.machine_key) query = query.eq("machine_key", match.machine_key);
    return query;
  };
  let { data, error } = await run(selectLocked);
  if (error && /import_locked/.test(error.message ?? "")) {
    const fallback = await run(selectBase);
    data = fallback.data;
    error = fallback.error;
  }
  if (error && /slip_mark/.test(error.message ?? "")) {
    const fallback = await run(selectLocked.replace(",slip_mark", ""));
    data = fallback.data;
    error = fallback.error;
    if (error && /import_locked/.test(error.message ?? "")) {
      const fallbackBase = await run(selectBase.replace(",slip_mark", ""));
      data = fallbackBase.data;
      error = fallbackBase.error;
    }
  }
  if (error && /facility_name_manual/.test(error.message ?? "")) {
    const fallback = await run(selectLocked.replace(",facility_name_manual", ""));
    data = fallback.data;
    error = fallback.error;
    if (error && /import_locked|slip_mark/.test(error.message ?? "")) {
      const fallbackBase = await run(selectBase.replace(",facility_name_manual", "").replace(",slip_mark", ""));
      data = fallbackBase.data;
      error = fallbackBase.error;
    }
  }
  if (error) throw new Error(error.message);
  for (const row of (data ?? []) as unknown as Array<RecordRow & { work_date?: string; source_kind?: string; import_locked?: boolean }>) {
    if (row.record_status === "hidden" || row.record_status === "deleted") continue;
    if (row.source_kind === "import" || row.import_locked) continue;
    if (row.work_date && isExcelOfficialDate(row.work_date)) continue;
    const next = hasManualServiceInput(row) ? "deleted" : "hidden";
    const before = ctx ? await snapshotRecord(supabase, row.id) : null;
    const updated = await supabase
      .from("service_records")
      .update({ record_status: next })
      .eq("id", row.id);
    if (updated.error) throw new Error(updated.error.message);
    if (ctx) {
      const after = await snapshotRecord(supabase, row.id);
      rememberChange(ctx, {
        id: row.id,
        targetName: targetNameFrom(after ?? before, ["company_name", "site_name", "customer_name"]),
        action: next === "deleted" ? "delete" : "update",
        before,
        after,
      });
    }
  }
}

async function syncSchedule(
  supabase: SupabaseClient,
  scheduleId: string,
  ctx?: SyncLogContext
): Promise<void> {
  let schedule = await supabase
    .from("schedules")
    .select("id,schedule_date,entry_type,customer_name,site_name,visit_kind,deleted_at")
    .eq("id", scheduleId)
    .maybeSingle();
  if (schedule.error && /visit_kind|deleted_at/.test(schedule.error.message ?? "")) {
    schedule = await supabase
      .from("schedules")
      .select("id,schedule_date,entry_type,customer_name,site_name,visit_kind")
      .eq("id", scheduleId)
      .maybeSingle();
  }
  if (schedule.error && /visit_kind/.test(schedule.error.message ?? "")) {
    schedule = await supabase
      .from("schedules")
      .select("id,schedule_date,entry_type,customer_name,site_name")
      .eq("id", scheduleId)
      .maybeSingle();
  }
  if (schedule.error) throw new Error(schedule.error.message);
  if ((schedule.data as { deleted_at?: string | null } | null)?.deleted_at) {
    // 論理削除した予定は作り直さない。残っている機器キーの実績だけ既存ルールで外す。
    const goneDate = String((schedule.data as { schedule_date?: string } | null)?.schedule_date ?? "");
    if (isPastScheduleDate(goneDate)) return;
    await markGone(supabase, { schedule_id: scheduleId }, ctx);
    return;
  }
  if (!schedule.data || (schedule.data as { entry_type: string }).entry_type !== "visit") {
    const goneDate = String((schedule.data as { schedule_date?: string } | null)?.schedule_date ?? "");
    // 過去予定の区分変更では、入力済み実績を消さない
    if (schedule.data && isPastScheduleDate(goneDate)) return;
    await markGone(supabase, { schedule_id: scheduleId }, ctx);
    return;
  }

  const officialDate = (schedule.data as { schedule_date?: string }).schedule_date ?? "";
  if (isExcelOfficialDate(officialDate)) {
    // 2026-12-23 までの正式記録は Excel 取込行。予定保存では作らない・上書きしない。
    await hideOfficialCalendarRecords(supabase, { schedule_id: scheduleId }, ctx);
    return;
  }

  const row = schedule.data as {
    id: string;
    schedule_date: string;
    customer_name: string;
    site_name: string;
    visit_kind?: string | null;
  };
  const visitKind = normalizeVisitKind(row.visit_kind);

  let units = await supabase
    .from("schedule_equipment_units")
    .select("machine_key,unit_index,equipment_name,machine_number,facility_name,inspection_type,member_ids,moved_at,deleted_at")
    .eq("schedule_id", scheduleId)
    .is("moved_at", null)
    .is("deleted_at", null)
    .order("unit_index", { ascending: true });
  if (units.error && /facility_name/.test(units.error.message ?? "")) {
    const fallbackFacility = await supabase
      .from("schedule_equipment_units")
      .select("machine_key,unit_index,equipment_name,machine_number,inspection_type,member_ids,moved_at")
      .eq("schedule_id", scheduleId)
      .is("moved_at", null)
      .order("unit_index", { ascending: true });
    units = fallbackFacility as typeof units;
  }
  if (units.error && /machine_number|moved_at/.test(units.error.message ?? "")) {
    const fallbackUnits = await supabase
      .from("schedule_equipment_units")
      .select("machine_key,unit_index,equipment_name,machine_number,facility_name,inspection_type,member_ids")
      .eq("schedule_id", scheduleId)
      .order("unit_index", { ascending: true });
    units = fallbackUnits as typeof units;
  }
  if (units.error && /facility_name/.test(units.error.message ?? "")) {
    const fallbackUnits = await supabase
      .from("schedule_equipment_units")
      .select("machine_key,unit_index,equipment_name,machine_number,inspection_type,member_ids")
      .eq("schedule_id", scheduleId)
      .order("unit_index", { ascending: true });
    units = fallbackUnits as typeof units;
  }
  if (units.error && /machine_number/.test(units.error.message ?? "")) {
    const fallbackUnits = await supabase
      .from("schedule_equipment_units")
      .select("machine_key,unit_index,equipment_name,inspection_type,member_ids")
      .eq("schedule_id", scheduleId)
      .order("unit_index", { ascending: true });
    units = fallbackUnits as typeof units;
  }
  if (units.error) throw new Error(units.error.message);

  const assignments = await supabase
    .from("schedule_assignments")
    .select("member_id")
    .eq("schedule_id", scheduleId);
  if (assignments.error) throw new Error(assignments.error.message);
  const commonIds = ((assignments.data ?? []) as { member_id: string }[]).map((item) => item.member_id);

  const unitRows = ((units.data ?? []) as UnitRow[]).filter(
    (unit) => !unit.moved_at && !unit.deleted_at
  );
  const allMemberIds = [
    ...commonIds,
    ...unitRows.flatMap((unit) => (Array.isArray(unit.member_ids) ? unit.member_ids : [])),
  ];
  const names = await memberNames(supabase, allMemberIds);

  let existing = await supabase
    .from("service_records")
    .select(
      "id,machine_key,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,slip_mark,notes,category_manual,work_content_manual,machine_number_manual,facility_name_manual,workers_manual,record_status"
    )
    .eq("source_kind", "visit")
    .eq("schedule_id", scheduleId);
  if (existing.error && /facility_name_manual/.test(existing.error.message ?? "")) {
    const fallbackFacilityManual = await supabase
      .from("service_records")
      .select(
        "id,machine_key,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,slip_mark,notes,category_manual,work_content_manual,machine_number_manual,workers_manual,record_status"
      )
      .eq("source_kind", "visit")
      .eq("schedule_id", scheduleId);
    existing = fallbackFacilityManual as typeof existing;
  }
  if (existing.error && /work_content_manual|machine_number_manual|workers_manual/.test(existing.error.message ?? "")) {
    const fallbackExisting = await supabase
      .from("service_records")
      .select(
        "id,machine_key,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,slip_mark,notes,category_manual,record_status"
      )
      .eq("source_kind", "visit")
      .eq("schedule_id", scheduleId);
    existing = fallbackExisting as typeof existing;
  }
  if (existing.error && /slip_mark/.test(existing.error.message ?? "")) {
    const fallbackMark = await supabase
      .from("service_records")
      .select(
        "id,machine_key,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,notes,category_manual,record_status"
      )
      .eq("source_kind", "visit")
      .eq("schedule_id", scheduleId);
    existing = fallbackMark as typeof existing;
  }
  if (existing.error) throw new Error(existing.error.message);
  const byKey = new Map(
    ((existing.data ?? []) as RecordRow[])
      .filter((item) => item.machine_key)
      .map((item) => [item.machine_key as string, item])
  );

  const seen = new Set<string>();
  const company = companyNameOf(row.site_name ?? "", row.customer_name ?? "");

  for (const unit of unitRows) {
    if (!unit.machine_key) continue;
    seen.add(unit.machine_key);
    const unitMembers = Array.isArray(unit.member_ids) ? unit.member_ids.filter(Boolean) : [];
    const workers = namesOf(unitMembers.length > 0 ? unitMembers : commonIds, names);
    const current = byKey.get(unit.machine_key);
    const workContent = unit.inspection_type ?? "";
    const snapshot: Record<string, unknown> = {
      work_date: row.schedule_date,
      customer_name: row.customer_name ?? "",
      site_name: row.site_name ?? "",
      company_name: company,
      equipment_name: unit.equipment_name ?? "",
      unit_index: unit.unit_index,
      record_status: "active",
    };
    if (!current?.facility_name_manual) snapshot.facility_name = (unit.facility_name ?? "").trim();
    if (!current || !current.workers_manual) snapshot.workers = workers;
    if (!current) {
      const category = categoryFromVisitKind(visitKind) || categoryFromWorkContent(workContent);
      const inserted = await supabase.from("service_records").insert({
        source_kind: "visit",
        schedule_id: scheduleId,
        machine_key: unit.machine_key,
        category,
        work_content: workContent,
        machine_number: (unit.machine_number ?? "").trim(),
        facility_name: (unit.facility_name ?? "").trim(),
        ...snapshot,
      });
      if (inserted.error && /facility_name/.test(inserted.error.message ?? "")) {
        const insertPayload: Record<string, unknown> = {
          source_kind: "visit",
          schedule_id: scheduleId,
          machine_key: unit.machine_key,
          category,
          work_content: workContent,
          machine_number: (unit.machine_number ?? "").trim(),
          ...snapshot,
        };
        const { facility_name: _facility, ...withoutFacility } = insertPayload;
        void _facility;
        const retry = await supabase.from("service_records").insert(withoutFacility);
        if (retry.error) throw new Error(retry.error.message);
      } else if (inserted.error) {
        throw new Error(inserted.error.message);
      }
      if (ctx) {
        const created = await supabase
          .from("service_records")
          .select("id")
          .eq("source_kind", "visit")
          .eq("schedule_id", scheduleId)
          .eq("machine_key", unit.machine_key)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const createdId = (created.data as { id?: string } | null)?.id;
        if (createdId) {
          const after = await snapshotRecord(supabase, createdId);
          rememberChange(ctx, {
            id: createdId,
            targetName: targetNameFrom(after, ["company_name", "site_name", "customer_name"]),
            action: "create",
            before: null,
            after,
          });
        }
      }
      continue;
    }
    if (current.record_status === "hidden" || current.record_status === "deleted") {
      // 非表示・削除した行は、同じ機械が戻っても作り直さない
      continue;
    }
    if (!current.work_content_manual) snapshot.work_content = workContent;
    // 手動修正した機械番号は、カレンダー同期で上書きしない
    if (!current.machine_number_manual && !(current.machine_number ?? "").trim()) {
      snapshot.machine_number = (unit.machine_number ?? "").trim();
    }
    if (!current.category_manual) {
      const category = categoryFromVisitKind(visitKind) || categoryFromWorkContent(workContent);
      if (category) snapshot.category = category;
    }
    const before = ctx ? await snapshotRecord(supabase, current.id) : null;
    let updated = await supabase.from("service_records").update(snapshot).eq("id", current.id);
    if (updated.error && /facility_name/.test(updated.error.message ?? "")) {
      const { facility_name: _facility, ...withoutFacility } = snapshot;
      void _facility;
      updated = await supabase.from("service_records").update(withoutFacility).eq("id", current.id);
    }
    if (updated.error) throw new Error(updated.error.message);
    if (ctx) {
      const after = await snapshotRecord(supabase, current.id);
      rememberChange(ctx, {
        id: current.id,
        targetName: targetNameFrom(after ?? before, ["company_name", "site_name", "customer_name"]),
        action: "update",
        before,
        after,
      });
    }
  }

  const pastSchedule = isPastScheduleDate(row.schedule_date);
  for (const [key, current] of byKey) {
    if (seen.has(key)) continue;
    // 過去予定から機械を外しても、入力済み実績は残す
    if (pastSchedule) continue;
    await markGone(supabase, { schedule_id: scheduleId, machine_key: key }, ctx);
    void current;
  }
}

async function syncEmergency(
  supabase: SupabaseClient,
  emergencyId: string,
  ctx?: SyncLogContext
): Promise<void> {
  let emergency = await supabase
    .from("schedule_emergencies")
    .select("id,schedule_id,customer_name,site_name,equipment_name,inspection_type,received_at,started_at,created_at,status,deleted_at")
    .eq("id", emergencyId)
    .maybeSingle();
  if (emergency.error && /deleted_at/.test(emergency.error.message ?? "")) {
    const fallback = await supabase
      .from("schedule_emergencies")
      .select("id,schedule_id,customer_name,site_name,equipment_name,inspection_type,received_at,started_at,created_at,status")
      .eq("id", emergencyId)
      .maybeSingle();
    emergency = fallback as typeof emergency;
  }
  if (emergency.error) throw new Error(emergency.error.message);
  if (!emergency.data || (emergency.data as { deleted_at?: string | null }).deleted_at) {
    await markGone(supabase, { emergency_id: emergencyId }, ctx);
    return;
  }
  const row = emergency.data as {
    id: string;
    customer_name: string;
    site_name: string;
    equipment_name: string;
    inspection_type: string;
    received_at: string | null;
    started_at: string | null;
    created_at: string;
    status: string | null;
  };
  if (row.status === "cancelled") {
    await markGone(supabase, { emergency_id: emergencyId }, ctx);
    return;
  }

  const stamp = row.started_at || row.received_at || row.created_at;
  const workDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(stamp));
  if (isExcelOfficialDate(workDate)) {
    await hideOfficialCalendarRecords(supabase, { emergency_id: emergencyId }, ctx);
    return;
  }

  const assignments = await supabase
    .from("schedule_emergency_assignments")
    .select("member_id")
    .eq("emergency_id", emergencyId);
  if (assignments.error) throw new Error(assignments.error.message);
  const memberIds = ((assignments.data ?? []) as { member_id: string }[]).map((item) => item.member_id);
  const names = await memberNames(supabase, memberIds);

  let existing = await supabase
    .from("service_records")
    .select("id,record_status,work_content_manual,category_manual,workers_manual")
    .eq("source_kind", "emergency")
    .eq("emergency_id", emergencyId)
    .maybeSingle();
  if (existing.error && /work_content_manual|workers_manual/.test(existing.error.message ?? "")) {
    const fallbackExisting = await supabase
      .from("service_records")
      .select("id,record_status")
      .eq("source_kind", "emergency")
      .eq("emergency_id", emergencyId)
      .maybeSingle();
    existing = fallbackExisting as typeof existing;
  }
  if (existing.error) throw new Error(existing.error.message);

  const workContent = row.inspection_type ?? "";
  const snapshot: Record<string, unknown> = {
    work_date: workDate,
    customer_name: row.customer_name ?? "",
    site_name: row.site_name ?? "",
    company_name: companyNameOf(row.site_name ?? "", row.customer_name ?? ""),
    equipment_name: row.equipment_name ?? "",
    record_status: "active",
  };
  if (!existing.data || !(existing.data as { workers_manual?: boolean }).workers_manual) {
    snapshot.workers = namesOf(memberIds, names);
  }

  if (!existing.data) {
    const inserted = await supabase.from("service_records").insert({
      source_kind: "emergency",
      emergency_id: emergencyId,
      schedule_id: (emergency.data as { schedule_id?: string }).schedule_id ?? null,
      category: "突発",
      work_content: workContent,
      ...snapshot,
    });
    if (inserted.error) throw new Error(inserted.error.message);
    if (ctx) {
      const created = await supabase
        .from("service_records")
        .select("id")
        .eq("source_kind", "emergency")
        .eq("emergency_id", emergencyId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const createdId = (created.data as { id?: string } | null)?.id;
      if (createdId) {
        const after = await snapshotRecord(supabase, createdId);
        rememberChange(ctx, {
          id: createdId,
          targetName: targetNameFrom(after, ["company_name", "site_name", "customer_name"]),
          action: "create",
          before: null,
          after,
        });
      }
    }
    return;
  }
  if (
    (existing.data as { record_status: string }).record_status === "hidden" ||
    (existing.data as { record_status: string }).record_status === "deleted"
  ) {
    return;
  }
  if (!(existing.data as { work_content_manual?: boolean }).work_content_manual) {
    snapshot.work_content = workContent;
  }
  const existingId = (existing.data as { id: string }).id;
  const before = ctx ? await snapshotRecord(supabase, existingId) : null;
  const updated = await supabase.from("service_records").update(snapshot).eq("id", existingId);
  if (updated.error) throw new Error(updated.error.message);
  if (ctx) {
    const after = await snapshotRecord(supabase, existingId);
    rememberChange(ctx, {
      id: existingId,
      targetName: targetNameFrom(after ?? before, ["company_name", "site_name", "customer_name"]),
      action: "update",
      before,
      after,
    });
  }
}

async function runJob(
  supabase: SupabaseClient,
  kind: JobKind,
  targetId: string,
  ctx?: SyncLogContext
): Promise<void> {
  if (kind === "schedule") await syncSchedule(supabase, targetId, ctx);
  else if (kind === "schedule_gone") await markGone(supabase, { schedule_id: targetId }, ctx);
  else if (kind === "emergency") await syncEmergency(supabase, targetId, ctx);
  else await markGone(supabase, { emergency_id: targetId }, ctx);
}

export async function enqueueServiceRecordSync(
  supabase: SupabaseClient,
  kind: JobKind,
  targetIds: string[]
): Promise<void> {
  const ids = [...new Set(targetIds.filter(Boolean))];
  if (ids.length === 0) return;
  const inserted = await supabase.from("service_record_sync_jobs").insert(
    ids.map((id) => ({ target_kind: kind, target_id: id, status: "pending" }))
  );
  if (inserted.error) {
    if (missing(inserted.error)) return;
    throw new Error(inserted.error.message);
  }
}

export async function processServiceRecordSyncJobs(
  supabase: SupabaseClient,
  limit = 40,
  options?: SyncLogOptions
): Promise<{ processed: number; failed: number; missing: boolean }> {
  const pending = await supabase
    .from("service_record_sync_jobs")
    .select("id,target_kind,target_id,attempts")
    .in("status", ["pending", "failed"])
    .order("created_at", { ascending: true })
    .limit(limit);
  if (pending.error) {
    if (missing(pending.error)) return { processed: 0, failed: 0, missing: true };
    throw new Error(pending.error.message);
  }

  let processed = 0;
  let failed = 0;
  for (const job of pending.data ?? []) {
    const item = job as {
      id: string;
      target_kind: JobKind;
      target_id: string;
      attempts: number;
    };
    try {
      // ジョブは予定内容を持たない。実行時に最新の予定を読むので、古い処理が新しい内容を上書きしない。
      const ctx = logContext(options);
      await runJob(supabase, item.target_kind, item.target_id, ctx);
      await flushSyncLogs(ctx);
      const done = await supabase
        .from("service_record_sync_jobs")
        .update({ status: "done", last_error: "", attempts: item.attempts + 1 })
        .eq("id", item.id);
      if (done.error) throw new Error(done.error.message);
      processed += 1;
    } catch (error) {
      failed += 1;
      await supabase
        .from("service_record_sync_jobs")
        .update({
          status: "failed",
          attempts: item.attempts + 1,
          last_error: error instanceof Error ? error.message : "同期に失敗しました。",
        })
        .eq("id", item.id);
    }
  }
  return { processed, failed, missing: false };
}

/** 既存の訪問予定と突発を実績へ写す。GET からは呼ばない。 */
export async function backfillServiceRecords(
  supabase: SupabaseClient,
  options?: SyncLogOptions
): Promise<number> {
  let visits = await supabase.from("schedules").select("id").eq("entry_type", "visit").is("deleted_at", null);
  if (visits.error && /deleted_at/.test(visits.error.message ?? "")) {
    visits = await supabase.from("schedules").select("id").eq("entry_type", "visit");
  }
  if (visits.error) throw new Error(visits.error.message);
  let emergencies = await supabase.from("schedule_emergencies").select("id").is("deleted_at", null);
  if (emergencies.error && /deleted_at/.test(emergencies.error.message ?? "")) {
    emergencies = await supabase.from("schedule_emergencies").select("id");
  }
  if (emergencies.error) throw new Error(emergencies.error.message);
  const visitIds = ((visits.data ?? []) as { id: string }[]).map((row) => row.id);
  const emergencyIds = ((emergencies.data ?? []) as { id: string }[]).map((row) => row.id);
  const leftoverCtx = logContext(options);
  const leftoverRows = await supabase
    .from("service_records")
    .select("id")
    .in("source_kind", ["visit", "emergency"])
    .eq("record_status", "active")
    .lte("work_date", "2026-12-23");
  const leftoverBefores = new Map<string, Record<string, unknown> | null>();
  if (!leftoverRows.error) {
    for (const row of (leftoverRows.data ?? []) as Array<{ id: string }>) {
      leftoverBefores.set(row.id, await snapshotRecord(supabase, row.id));
    }
  }
  const leftover = await supabase
    .from("service_records")
    .update({ record_status: "hidden" })
    .in("source_kind", ["visit", "emergency"])
    .eq("record_status", "active")
    .lte("work_date", "2026-12-23");
  if (leftover.error && !missing(leftover.error)) throw new Error(leftover.error.message);
  if (!leftover.error) {
    for (const [id, before] of leftoverBefores) {
      const after = await snapshotRecord(supabase, id);
      rememberChange(leftoverCtx, {
        id,
        targetName: targetNameFrom(after ?? before, ["company_name", "site_name", "customer_name"]),
        action: "update",
        before,
        after,
      });
    }
    await flushSyncLogs(leftoverCtx);
  }
  await enqueueServiceRecordSync(supabase, "schedule", visitIds);
  await enqueueServiceRecordSync(supabase, "emergency", emergencyIds);
  let processed = 0;
  for (let i = 0; i < 50; i += 1) {
    const result = await processServiceRecordSyncJobs(supabase, 80, options);
    processed += result.processed;
    if (result.processed === 0) break;
  }
  return processed;
}

/** 予定保存の成功後に呼ぶ。失敗しても予定保存は取り消さない。再実行待ちは残す。 */
export async function syncServiceRecordsAfterScheduleChange(
  supabase: SupabaseClient,
  input: { savedIds?: string[]; removedIds?: string[]; request?: Request }
): Promise<void> {
  try {
    if (input.savedIds?.length) await enqueueServiceRecordSync(supabase, "schedule", input.savedIds);
    if (input.removedIds?.length) {
      await enqueueServiceRecordSync(supabase, "schedule_gone", input.removedIds);
    }
    await processServiceRecordSyncJobs(supabase, 40, { request: input.request, trigger: "auto" });
  } catch (error) {
    if (error && typeof error === "object" && missing(error as { message?: string; code?: string })) {
      return;
    }
    console.error("service record sync", error);
  }
}

export async function syncServiceRecordsAfterEmergencyChange(
  supabase: SupabaseClient,
  input: { savedIds?: string[]; removedIds?: string[]; request?: Request }
): Promise<void> {
  try {
    if (input.savedIds?.length) await enqueueServiceRecordSync(supabase, "emergency", input.savedIds);
    if (input.removedIds?.length) {
      await enqueueServiceRecordSync(supabase, "emergency_gone", input.removedIds);
    }
    await processServiceRecordSyncJobs(supabase, 40, { request: input.request, trigger: "auto" });
  } catch (error) {
    if (error && typeof error === "object" && missing(error as { message?: string; code?: string })) {
      return;
    }
    console.error("service record emergency sync", error);
  }
}
