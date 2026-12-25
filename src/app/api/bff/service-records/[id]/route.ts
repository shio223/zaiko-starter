import { bffDbError, bffGuard, bffJson, isIsoDate, isUuid, readJsonBody } from "@/lib/bff/guard";
import {
  SERVICE_RECORD_CATEGORIES,
  SERVICE_RECORD_EDITABLE,
  SERVICE_RECORD_MANUAL_EDITABLE,
  SERVICE_RECORD_REPORTS,
  SERVICE_RECORD_SPASS,
} from "@/lib/service-records/constants";
import {
  SERVICE_RECORD_SELECT,
  SERVICE_RECORD_SELECT_BASE,
  SERVICE_RECORD_SELECT_IMPORT,
} from "@/lib/service-records/record-select";
import { isHiddenCalendarDerivedRecord } from "@/lib/service-records/windows";
import {
  deleteServiceRecord,
  previewServiceRecordDelete,
  type ServiceRecordDeleteMode,
} from "@/lib/service-records/delete-record";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow } from "@/lib/operation-log/record";

type RouteContext = { params: Promise<{ id: string }> };

const CATEGORY = new Set<string>(["", ...SERVICE_RECORD_CATEGORIES]);
const REPORT = new Set<string>(["", ...SERVICE_RECORD_REPORTS]);
const SPASS = new Set<string>(["", ...SERVICE_RECORD_SPASS]);

async function denyDisplayDevice(request: Request) {
  try {
    const { resolveScheduleDisplayDevice } = await import("@/lib/device-auth/api-guard");
    if (await resolveScheduleDisplayDevice(request)) {
      return bffJson({ error: "閲覧専用端末では変更できません。" }, 403);
    }
  } catch {
    // 判定できないときは既存の認証結果に任せる
  }
  return null;
}

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const denied = await denyDisplayDevice(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isUuid(id)) return bffJson({ error: "実績が指定されていません。" }, 400);

  const body = await readJsonBody<Record<string, unknown>>(request);
  if (!body || typeof body.updated_at !== "string") {
    return bffJson({ error: "入力内容を確認してください。" }, 400);
  }

  let current = await guard.supabase
    .from("service_records")
    .select("id,updated_at,record_status,category_manual,source_kind,import_locked,work_date,slip_number")
    .eq("id", id)
    .maybeSingle();
  if (current.error && /import_locked|source_kind/.test(current.error.message ?? "")) {
    current = await guard.supabase
      .from("service_records")
      .select("id,updated_at,record_status,category_manual,slip_number")
      .eq("id", id)
      .maybeSingle();
  }
  if (current.error) return bffDbError(current.error);
  if (!current.data) return bffJson({ error: "実績が見つかりません。" }, 404);
  if ((current.data as { record_status: string }).record_status === "hidden") {
    return bffJson({ error: "この実績は表示できません。" }, 400);
  }
  if (
    isHiddenCalendarDerivedRecord({
      source_kind: (current.data as { source_kind?: string }).source_kind,
      work_date: (current.data as { work_date?: string | null }).work_date,
    })
  ) {
    return bffJson({ error: "この実績は表示できません。" }, 400);
  }
  if ((current.data as { updated_at: string }).updated_at !== body.updated_at) {
    return bffJson({ error: "他の端末で更新されています。最新の内容を確認してください。" }, 409);
  }

  const sourceKind = (current.data as { source_kind?: string }).source_kind ?? "";
  const editable = sourceKind === "manual" ? SERVICE_RECORD_MANUAL_EDITABLE : SERVICE_RECORD_EDITABLE;
  const allowed = new Set<string>([...editable, "slip_mark"]);
  for (const key of Object.keys(body)) {
    if (key === "updated_at") continue;
    if (!allowed.has(key)) {
      return bffJson({ error: "この項目は編集できません。" }, 400);
    }
  }
  const patch: Record<string, unknown> = {};
  for (const key of editable) {
    if (!(key in body)) continue;
    const value = typeof body[key] === "string" ? body[key].trim() : "";
    if (key === "work_date" && !isIsoDate(value)) {
      return bffJson({ error: "作業日を確認してください。" }, 400);
    }
    if (key === "category" && !CATEGORY.has(value)) {
      return bffJson({ error: "区分を確認してください。" }, 400);
    }
    if (key === "report_status" && !REPORT.has(value)) {
      return bffJson({ error: "報告書を確認してください。" }, 400);
    }
    if (key === "spass_status" && !SPASS.has(value)) {
      return bffJson({ error: "S-Passを確認してください。" }, 400);
    }
    patch[key] = value;
    if (key === "category") patch.category_manual = true;
    if (key === "work_content") patch.work_content_manual = true;
    if (key === "machine_number") patch.machine_number_manual = true;
    if (key === "facility_name") patch.facility_name_manual = true;
    if (key === "workers") patch.workers_manual = true;
    if (key === "company_name") {
      patch.site_name = value;
      patch.customer_name = value;
    }
  }
  if ("slip_mark" in body) {
    const mark = typeof body.slip_mark === "string" ? body.slip_mark.trim() : "";
    if (mark !== "" && mark !== "diagonal" && mark !== "yellow") {
      return bffJson({ error: "伝票番号の表示を確認してください。" }, 400);
    }
    patch.slip_mark = mark;
  }
  const currentSlip = String((current.data as { slip_number?: string }).slip_number ?? "").trim();
  const nextSlip =
    typeof patch.slip_number === "string"
      ? patch.slip_number
      : typeof body.slip_number === "string"
        ? body.slip_number.trim()
        : null;
  if (nextSlip && nextSlip !== currentSlip) {
    patch.slip_mark = "";
  }
  if (Object.keys(patch).length === 0) {
    return bffJson({ error: "変更する項目がありません。" }, 400);
  }

  const before = await snapshotRow(guard.supabase, "service_records", id);
  let saved = await guard.supabase
    .from("service_records")
    .update(patch)
    .eq("id", id)
    .eq("updated_at", body.updated_at)
    .select(SERVICE_RECORD_SELECT)
    .maybeSingle();
  if (saved.error && /facility_name_manual/.test(saved.error.message ?? "")) {
    const { facility_name_manual: _fm, ...withoutFacilityManual } = patch;
    void _fm;
    saved = await guard.supabase
      .from("service_records")
      .update(withoutFacilityManual)
      .eq("id", id)
      .eq("updated_at", body.updated_at)
      .select(SERVICE_RECORD_SELECT.replace(",facility_name_manual", ""))
      .maybeSingle();
  }
  if (saved.error && /work_content_manual|machine_number_manual|workers_manual/.test(saved.error.message ?? "")) {
    const {
      work_content_manual: _wc,
      machine_number_manual: _mn,
      workers_manual: _wm,
      facility_name_manual: _fm,
      ...withoutFlags
    } = patch;
    void _wc;
    void _mn;
    void _wm;
    void _fm;
    saved = await guard.supabase
      .from("service_records")
      .update(withoutFlags)
      .eq("id", id)
      .eq("updated_at", body.updated_at)
      .select(SERVICE_RECORD_SELECT_IMPORT)
      .maybeSingle();
  }
  if (saved.error && /work_date_text|source_month|import_locked/.test(saved.error.message ?? "")) {
    saved = await guard.supabase
      .from("service_records")
      .update(patch)
      .eq("id", id)
      .eq("updated_at", body.updated_at)
      .select(SERVICE_RECORD_SELECT_BASE)
      .maybeSingle();
  }
  if (saved.error && /facility_name/.test(saved.error.message ?? "")) {
    saved = await guard.supabase
      .from("service_records")
      .update(patch)
      .eq("id", id)
      .eq("updated_at", body.updated_at)
      .select(SERVICE_RECORD_SELECT.replace(",facility_name", ""))
      .maybeSingle();
  }
  if (saved.error && /slip_mark/.test(saved.error.message ?? "")) {
    if ("slip_mark" in patch) {
      return bffJson(
        {
          error:
            "伝票番号の斜線・黄色を保存する準備がまだできていません。supabase/migrations/068_service_record_category_s_and_slip_mark.sql の適用が必要です。",
        },
        503
      );
    }
    const withoutMark = SERVICE_RECORD_SELECT.replace(",slip_mark", "");
    saved = await guard.supabase
      .from("service_records")
      .update(patch)
      .eq("id", id)
      .eq("updated_at", body.updated_at)
      .select(withoutMark)
      .maybeSingle();
  }
  if (saved.error) return bffDbError(saved.error);
  if (!saved.data) {
    return bffJson({ error: "他の端末で更新されています。最新の内容を確認してください。" }, 409);
  }
  await auditWrite(request, {
    feature: "service_records",
    action: "update",
    targetId: id,
    targetName: String(
      (saved.data as { company_name?: string }).company_name ||
        (before?.company_name as string) ||
        ""
    ),
    before,
    after: saved.data,
    summary: slipMarkSummary(before, saved.data as Record<string, unknown>),
  });
  return bffJson({ data: saved.data });
}

function slipMarkSummary(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null
): string | undefined {
  const prev = String(before?.slip_mark ?? "");
  const next = String(after?.slip_mark ?? "");
  if (prev === next) return undefined;
  const parts: string[] = [];
  if (prev === "diagonal") parts.push("伝票番号の斜線を解除");
  if (prev === "yellow") parts.push("伝票番号の黄色を解除");
  if (next === "diagonal") parts.push("伝票番号に斜線を設定");
  if (next === "yellow") parts.push("伝票番号を黄色に設定");
  return parts.join("、") || "伝票番号の表示を変更";
}

export async function GET(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  if (!isUuid(id)) return bffJson({ error: "実績が指定されていません。" }, 400);
  try {
    const preview = await previewServiceRecordDelete(guard.supabase, id);
    return bffJson({ data: preview });
  } catch (error) {
    const message = error instanceof Error ? error.message : "削除内容を確認できませんでした。";
    const status = message.includes("見つかりません") ? 404 : 400;
    return bffJson({ error: message }, status);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const denied = await denyDisplayDevice(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isUuid(id)) return bffJson({ error: "実績が指定されていません。" }, 400);

  const body = await readJsonBody<{ mode?: string }>(request);
  const mode: ServiceRecordDeleteMode =
    body?.mode === "record_and_calendar" ? "record_and_calendar" : "record";

  try {
    const before = await snapshotRow(guard.supabase, "service_records", id);
    await deleteServiceRecord(guard.supabase, id, mode, guard.userId);
    const after = await snapshotRow(guard.supabase, "service_records", id);
    await auditWrite(request, {
      feature: "service_records",
      action: "delete",
      targetId: id,
      targetName: String(before?.company_name ?? ""),
      before,
      after,
      summary: mode === "record_and_calendar" ? "実績とカレンダーを削除" : "実績のみ削除",
    });
    return bffJson({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "削除できませんでした。";
    const status = message.includes("見つかりません") ? 404 : 400;
    return bffJson({ error: message }, status);
  }
}
