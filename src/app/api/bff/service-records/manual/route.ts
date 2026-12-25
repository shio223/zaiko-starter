import { bffDbError, bffGuard, bffJson, isIsoDate, readJsonBody } from "@/lib/bff/guard";
import {
  SERVICE_RECORD_CATEGORIES,
  SERVICE_RECORD_REPORTS,
  SERVICE_RECORD_SPASS,
} from "@/lib/service-records/constants";
import { SERVICE_RECORD_SELECT, SERVICE_RECORD_SELECT_BASE, SERVICE_RECORD_SELECT_IMPORT } from "@/lib/service-records/record-select";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { targetNameFrom } from "@/lib/operation-log/record";

const CATEGORY = new Set<string>(["", ...SERVICE_RECORD_CATEGORIES]);
const REPORT = new Set<string>(["", ...SERVICE_RECORD_REPORTS]);
const SPASS = new Set<string>(["", ...SERVICE_RECORD_SPASS]);

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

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

function hasManualContent(body: Record<string, unknown>, company: string): boolean {
  return Boolean(
    company ||
      textOf(body.equipment_name) ||
      textOf(body.machine_number) ||
      textOf(body.facility_name) ||
      textOf(body.category) ||
      textOf(body.work_content) ||
      textOf(body.work_hours) ||
      textOf(body.customer_contact) ||
      textOf(body.workers) ||
      textOf(body.report_status) ||
      textOf(body.spass_status) ||
      textOf(body.slip_number) ||
      textOf(body.notes)
  );
}

export async function POST(request: Request) {
  return withBusinessIdempotency(request, "service-records/manual", () => postManualServiceRecord(request));
}

async function postManualServiceRecord(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const denied = await denyDisplayDevice(request);
  if (denied) return denied;
  const body = await readJsonBody<Record<string, unknown>>(request);
  if (!body || !isIsoDate(body.work_date)) {
    return bffJson({ error: "作業日を確認してください。" }, 400);
  }
  const company = textOf(body.company_name) || textOf(body.site_name) || textOf(body.customer_name);
  const category = textOf(body.category);
  const report = textOf(body.report_status);
  const spass = textOf(body.spass_status);
  if (!CATEGORY.has(category)) return bffJson({ error: "区分を確認してください。" }, 400);
  if (!REPORT.has(report)) return bffJson({ error: "報告書を確認してください。" }, 400);
  if (!SPASS.has(spass)) return bffJson({ error: "S-Passを確認してください。" }, 400);
  if (!hasManualContent(body, company)) {
    return bffJson({ error: "作業日以外の項目を入力してください。講習・研修などでお客様名が空欄でも登録できます。" }, 400);
  }

  const payload = {
    source_kind: "manual" as const,
    work_date: body.work_date,
    site_name: company,
    customer_name: company,
    company_name: company,
    equipment_name: textOf(body.equipment_name),
    machine_number: textOf(body.machine_number),
    facility_name: textOf(body.facility_name),
    facility_name_manual: Boolean(textOf(body.facility_name)),
    category,
    category_manual: Boolean(category),
    work_content: textOf(body.work_content),
    work_content_manual: Boolean(textOf(body.work_content)),
    machine_number_manual: Boolean(textOf(body.machine_number)),
    work_hours: textOf(body.work_hours),
    customer_contact: textOf(body.customer_contact),
    workers: textOf(body.workers),
    report_status: report,
    spass_status: spass,
    slip_number: textOf(body.slip_number),
    notes: textOf(body.notes),
  };

  let inserted = await guard.supabase
    .from("service_records")
    .insert(payload)
    .select(SERVICE_RECORD_SELECT)
    .maybeSingle();
  if (inserted.error && /facility_name_manual/.test(inserted.error.message ?? "")) {
    const { facility_name_manual: _fm, ...withoutFacilityManual } = payload;
    void _fm;
    inserted = await guard.supabase
      .from("service_records")
      .insert(withoutFacilityManual)
      .select(SERVICE_RECORD_SELECT.replace(",facility_name_manual", ""))
      .maybeSingle();
  }
  if (inserted.error && /work_content_manual|machine_number_manual/.test(inserted.error.message ?? "")) {
    const { work_content_manual: _wc, machine_number_manual: _mn, facility_name_manual: _fm, ...withoutFlags } = payload;
    void _fm;
    void _wc;
    void _mn;
    inserted = await guard.supabase
      .from("service_records")
      .insert(withoutFlags)
      .select(SERVICE_RECORD_SELECT_IMPORT)
      .maybeSingle();
  }
  if (inserted.error && /work_date_text|source_month|import_locked/.test(inserted.error.message ?? "")) {
    inserted = await guard.supabase
      .from("service_records")
      .insert(payload)
      .select(SERVICE_RECORD_SELECT_BASE)
      .maybeSingle();
  }
  if (inserted.error && /facility_name/.test(inserted.error.message ?? "")) {
    inserted = await guard.supabase
      .from("service_records")
      .insert(payload)
      .select(SERVICE_RECORD_SELECT.replace(",facility_name", ""))
      .maybeSingle();
  }
  if (inserted.error) return bffDbError(inserted.error);
  const after = (inserted.data ?? null) as Record<string, unknown> | null;
  await auditWrite(request, {
    feature: "service_records",
    action: "create",
    targetId: typeof after?.id === "string" ? after.id : null,
    targetName: targetNameFrom(after, ["company_name", "site_name", "customer_name"]),
    before: null,
    after: after ?? payload,
  });
  return bffJson({ data: inserted.data });
}
