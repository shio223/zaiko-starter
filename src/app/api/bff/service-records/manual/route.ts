import { bffDbError, bffGuard, bffJson, isIsoDate, readJsonBody } from "@/lib/bff/guard";
import { SERVICE_RECORD_SELECT, SERVICE_RECORD_SELECT_BASE } from "@/lib/service-records/record-select";
import { companyNameOf } from "@/lib/service-records/types";

export async function POST(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody<Record<string, unknown>>(request);
  if (!body || !isIsoDate(body.work_date)) {
    return bffJson({ error: "作業日を確認してください。" }, 400);
  }
  const site = typeof body.site_name === "string" ? body.site_name.trim() : "";
  const customer = typeof body.customer_name === "string" ? body.customer_name.trim() : "";
  const payload = {
    source_kind: "manual" as const,
    work_date: body.work_date,
    site_name: site,
    customer_name: customer,
    company_name: companyNameOf(site, customer),
    equipment_name: typeof body.equipment_name === "string" ? body.equipment_name.trim() : "",
    work_content: typeof body.work_content === "string" ? body.work_content.trim() : "",
    workers: typeof body.workers === "string" ? body.workers.trim() : "",
  };
  let inserted = await guard.supabase
    .from("service_records")
    .insert(payload)
    .select(SERVICE_RECORD_SELECT)
    .maybeSingle();
  if (inserted.error && /work_date_text|source_month|import_locked/.test(inserted.error.message ?? "")) {
    inserted = await guard.supabase
      .from("service_records")
      .insert(payload)
      .select(SERVICE_RECORD_SELECT_BASE)
      .maybeSingle();
  }
  if (inserted.error) return bffDbError(inserted.error);
  return bffJson({ data: inserted.data });
}
