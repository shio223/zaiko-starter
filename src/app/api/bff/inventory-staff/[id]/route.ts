import { bffDbError, bffError, bffGuard, bffJson, isUuid, readJsonBody } from "@/lib/bff/guard";
import { normalizeStaffCode, normalizeStaffName, validateStaffCode, validateStaffName } from "@/lib/inventory/staff-code";
import {
  INVENTORY_STAFF_SELECT,
  INVENTORY_STAFF_TABLE,
} from "@/lib/supabase/inventory-staff-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow, targetNameFrom } from "@/lib/operation-log/record";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  if (!isUuid(id)) return bffError("担当者が指定されていません。", 400);
  const { data, error } = await guard.supabase
    .from(INVENTORY_STAFF_TABLE)
    .select(INVENTORY_STAFF_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (error) return bffDbError(error, 500);
  if (!data) return bffJson({ data: null }, 404);
  return bffJson({ data });
}

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  if (!isUuid(id)) return bffError("担当者が指定されていません。", 400);
  const body = await readJsonBody<{ staff_code?: unknown; staff_name?: unknown }>(request);
  if (!body) return bffError("リクエスト形式が不正です。", 400);
  const staffCode = typeof body.staff_code === "string" ? body.staff_code : "";
  const staffName = typeof body.staff_name === "string" ? body.staff_name : "";
  const codeError = validateStaffCode(staffCode);
  const nameError = validateStaffName(staffName);
  if (codeError || nameError) return bffError(codeError ?? nameError ?? "入力内容を確認してください。", 400);
  const before = await snapshotRow(guard.supabase, INVENTORY_STAFF_TABLE, id);
  const { data, error } = await guard.supabase
    .from(INVENTORY_STAFF_TABLE)
    .update({
      staff_code: normalizeStaffCode(staffCode),
      staff_name: normalizeStaffName(staffName),
    })
    .eq("id", id)
    .select(INVENTORY_STAFF_SELECT)
    .maybeSingle();
  if (error) {
    if (error.code === "23505") {
      return bffError("同じ担当者コードが既に登録されています。", 400);
    }
    return bffDbError(error);
  }
  if (!data) return bffError("担当者が見つかりません。", 404);
  await auditWrite(request, {
    feature: "masters",
    action: "update",
    targetId: id,
    targetName: targetNameFrom(data as Record<string, unknown>, ["staff_name", "staff_code"]),
    before,
    after: data,
  });
  return bffJson({ data });
}

export async function DELETE(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  if (!isUuid(id)) return bffError("担当者が指定されていません。", 400);
  const before = await snapshotRow(guard.supabase, INVENTORY_STAFF_TABLE, id);
  const { error } = await guard.supabase.from(INVENTORY_STAFF_TABLE).delete().eq("id", id);
  if (error) return bffDbError(error);
  await auditWrite(request, {
    feature: "masters",
    action: "delete",
    targetId: id,
    targetName: targetNameFrom(before, ["staff_name", "staff_code"]),
    before,
    after: null,
  });
  return bffJson({ ok: true });
}
