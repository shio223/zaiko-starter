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
import { hasManualServiceInput } from "@/lib/service-records/types";
import { isHiddenCalendarDerivedRecord } from "@/lib/service-records/windows";

type RouteContext = { params: Promise<{ id: string }> };

const CATEGORY = new Set<string>(["", ...SERVICE_RECORD_CATEGORIES]);
const REPORT = new Set<string>(["", ...SERVICE_RECORD_REPORTS]);
const SPASS = new Set<string>(["", ...SERVICE_RECORD_SPASS]);

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  if (!isUuid(id)) return bffJson({ error: "実績が指定されていません。" }, 400);

  const body = await readJsonBody<Record<string, unknown>>(request);
  if (!body || typeof body.updated_at !== "string") {
    return bffJson({ error: "入力内容を確認してください。" }, 400);
  }

  let current = await guard.supabase
    .from("service_records")
    .select("id,updated_at,record_status,category_manual,source_kind,import_locked,work_date")
    .eq("id", id)
    .maybeSingle();
  if (current.error && /import_locked|source_kind/.test(current.error.message ?? "")) {
    current = await guard.supabase
      .from("service_records")
      .select("id,updated_at,record_status,category_manual")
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
    if (key === "company_name") {
      patch.site_name = value;
      patch.customer_name = value;
    }
  }
  if (Object.keys(patch).length === 0) {
    return bffJson({ error: "変更する項目がありません。" }, 400);
  }

  let saved = await guard.supabase
    .from("service_records")
    .update(patch)
    .eq("id", id)
    .eq("updated_at", body.updated_at)
    .select(SERVICE_RECORD_SELECT)
    .maybeSingle();
  if (saved.error && /work_content_manual|machine_number_manual/.test(saved.error.message ?? "")) {
    const { work_content_manual: _wc, machine_number_manual: _mn, ...withoutFlags } = patch;
    void _wc;
    void _mn;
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
  if (saved.error) return bffDbError(saved.error);
  if (!saved.data) {
    return bffJson({ error: "他の端末で更新されています。最新の内容を確認してください。" }, 409);
  }
  return bffJson({ data: saved.data });
}

export async function DELETE(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  if (!isUuid(id)) return bffJson({ error: "実績が指定されていません。" }, 400);

  const current = await guard.supabase
    .from("service_records")
    .select(
      "id,source_kind,machine_number,customer_contact,work_hours,report_status,spass_status,slip_number,notes,category_manual"
    )
    .eq("id", id)
    .maybeSingle();
  if (current.error) return bffDbError(current.error);
  if (!current.data) return bffJson({ error: "実績が見つかりません。" }, 404);
  const row = current.data as {
    source_kind: string;
    machine_number: string;
    customer_contact: string;
    work_hours: string;
    report_status: string;
    spass_status: string;
    slip_number: string;
    notes: string;
    category_manual: boolean;
  };
  if (row.source_kind === "visit" || row.source_kind === "emergency") {
    return bffJson({ error: "予定から作られた実績は、この画面から消せません。" }, 400);
  }
  const next = hasManualServiceInput(row) ? "deleted" : "hidden";
  const updated = await guard.supabase
    .from("service_records")
    .update({ record_status: next })
    .eq("id", id);
  if (updated.error) return bffDbError(updated.error);
  return bffJson({ ok: true });
}
