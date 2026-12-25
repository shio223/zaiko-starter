import { bffDbError, bffError, bffGuard, bffJson, readJsonBody } from "@/lib/bff/guard";
import { normalizeStaffCode, normalizeStaffName, validateStaffCode, validateStaffName } from "@/lib/inventory/staff-code";
import {
  INVENTORY_STAFF_SELECT,
  INVENTORY_STAFF_TABLE,
} from "@/lib/supabase/inventory-staff-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { targetNameFrom } from "@/lib/operation-log/record";

function staffPayload(body: { staff_code?: unknown; staff_name?: unknown }) {
  const staffCode = typeof body.staff_code === "string" ? body.staff_code : "";
  const staffName = typeof body.staff_name === "string" ? body.staff_name : "";
  const codeError = validateStaffCode(staffCode);
  const nameError = validateStaffName(staffName);
  if (codeError || nameError) {
    return { error: codeError ?? nameError ?? "入力内容を確認してください。" };
  }
  return {
    row: {
      staff_code: normalizeStaffCode(staffCode),
      staff_name: normalizeStaffName(staffName),
    },
  };
}

export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const { data, error } = await guard.supabase
    .from(INVENTORY_STAFF_TABLE)
    .select(INVENTORY_STAFF_SELECT)
    .order("staff_code", { ascending: true });
  if (error) return bffDbError(error, 500);
  return bffJson({ data: data ?? [] });
}

export async function POST(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody<{ staff_code?: unknown; staff_name?: unknown }>(request);
  if (!body) return bffError("リクエスト形式が不正です。", 400);
  const parsed = staffPayload(body);
  if ("error" in parsed) return bffError(parsed.error ?? "入力内容を確認してください。", 400);
  const { data, error } = await guard.supabase
    .from(INVENTORY_STAFF_TABLE)
    .insert(parsed.row)
    .select(INVENTORY_STAFF_SELECT)
    .single();
  if (error) {
    if (error.code === "23505") {
      return bffError("同じ担当者コードが既に登録されています。", 400);
    }
    return bffDbError(error);
  }
  await auditWrite(request, {
    feature: "masters",
    action: "create",
    targetId: (data as { id?: string }).id ?? null,
    targetName: targetNameFrom(data as Record<string, unknown>, ["staff_name", "staff_code"]),
    before: null,
    after: data,
  });
  return bffJson({ data });
}
