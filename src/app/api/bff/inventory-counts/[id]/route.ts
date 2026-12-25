import { bffError, bffGuard, bffJson, isUuid, readJsonBody } from "@/lib/bff/guard";
import { checkCountedQuantity } from "@/lib/inventory/counted-quantity";
import {
  INVENTORY_COUNT_LINES_TABLE,
  INVENTORY_COUNTS_TABLE,
} from "@/lib/supabase/inventory-counts-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow } from "@/lib/operation-log/record";

type RouteContext = { params: Promise<{ id: string }> };

/** 実数入力 { lineId, countedQuantity }（差異はサーバーで帳簿数から再計算） */
export async function PATCH(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const { id } = await context.params;
  if (!isUuid(id)) return bffError("棚卸が指定されていません。", 400);

  const body = await readJsonBody<{ lineId?: string; countedQuantity?: number }>(request);
  if (!body) return bffError("リクエスト形式が不正です。", 400);
  const counted = body.countedQuantity;
  if (!isUuid(body.lineId) || typeof counted !== "number" || !Number.isFinite(counted)) {
    return bffError("入力内容を確認してください。", 400);
  }
  const checked = checkCountedQuantity(String(counted));
  if (!checked.ok) {
    return bffError("実棚数は0以上で入力してください。", 400);
  }

  const { data: header, error: headerError } = await guard.supabase
    .from(INVENTORY_COUNTS_TABLE)
    .select("status")
    .eq("id", id)
    .maybeSingle();
  if (headerError) return bffError(headerError.message, 500, { code: headerError.code });
  if (!header) return bffError("棚卸が見つかりません。", 404);
  if (header.status === "completed") {
    return bffError("この棚卸は既に確定済みです。", 400);
  }

  const { data: line, error: fetchError } = await guard.supabase
    .from(INVENTORY_COUNT_LINES_TABLE)
    .select("id,book_quantity")
    .eq("id", body.lineId)
    .eq("inventory_count_id", id)
    .maybeSingle();
  if (fetchError) return bffError(fetchError.message, 500, { code: fetchError.code });
  if (!line) return bffError("明細が見つかりません。", 404);

  const before = await snapshotRow(guard.supabase, INVENTORY_COUNT_LINES_TABLE, body.lineId);
  const { error } = await guard.supabase
    .from(INVENTORY_COUNT_LINES_TABLE)
    .update({ counted_quantity: counted, variance: counted - Number(line.book_quantity) })
    .eq("id", body.lineId)
    .eq("inventory_count_id", id);
  if (error) return bffError(error.message, 400, { code: error.code });

  const after = await snapshotRow(guard.supabase, INVENTORY_COUNT_LINES_TABLE, body.lineId);
  await auditWrite(request, {
    feature: "inventory_count",
    action: "update",
    targetId: body.lineId,
    targetName: String(after?.part_number ?? before?.part_number ?? ""),
    before,
    after,
    summary: "実棚数入力",
  });
  return bffJson({ ok: true });
}

export async function DELETE(request: Request, context: RouteContext) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const { id } = await context.params;
  if (!isUuid(id)) return bffError("棚卸が指定されていません。", 400);

  const { data: header, error: headerError } = await guard.supabase
    .from(INVENTORY_COUNTS_TABLE)
    .select("status")
    .eq("id", id)
    .maybeSingle();
  if (headerError) return bffError(headerError.message, 500, { code: headerError.code });
  if (!header) return bffError("棚卸が見つかりません。", 404);
  if (header.status === "completed") {
    return bffError("確定済みの棚卸は削除できません。", 400);
  }

  const before = await snapshotRow(guard.supabase, INVENTORY_COUNTS_TABLE, id);
  const { error } = await guard.supabase.from(INVENTORY_COUNTS_TABLE).delete().eq("id", id);
  if (error) return bffError(error.message, 400, { code: error.code });

  await auditWrite(request, {
    feature: "inventory_count",
    action: "delete",
    targetId: id,
    targetName: String(before?.title ?? ""),
    before,
    after: null,
  });
  return bffJson({ ok: true });
}
