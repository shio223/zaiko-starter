import {
  bffError,
  bffGuard,
  bffJson,
  isUuid,
  readJsonBody,
} from "@/lib/bff/guard";
import { PRODUCTS_TABLE } from "@/lib/supabase/products-schema";
import {
  STOCK_MOVEMENTS_SELECT,
  STOCK_MOVEMENTS_TABLE,
} from "@/lib/supabase/stock-movements-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow } from "@/lib/operation-log/record";

/** 入出庫履歴（stock_movements）一覧 */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const { data, error } = await guard.supabase
    .from(STOCK_MOVEMENTS_TABLE)
    .select(STOCK_MOVEMENTS_SELECT)
    .order("performed_at", { ascending: false });
  if (error) return bffError(error.message, 500, { code: error.code });

  return bffJson({ data: data ?? [] });
}

type Body = {
  action?: string;
  productId?: string;
  quantityBefore?: number;
  quantityAfter?: number;
  partNumber?: string;
  productName?: string;
  shelfNumber?: string;
  memo?: string;
};

/**
 * - record-adjust: 棚卸調整（在庫数を更新し、movement_type=adjust の履歴を1行追加）
 * - find-product-id: 品番から製品 id を引く（KEYENCE 取込の存在確認・読取のみ）
 */
export async function POST(request: Request) {
  return withBusinessIdempotency(request, "stock-movements", () => postStockMovement(request));
}

async function postStockMovement(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const body = await readJsonBody<Body>(request);
  if (!body) return bffError("リクエスト形式が不正です。", 400);

  if (body.action === "find-product-id") {
    const partNumber = typeof body.partNumber === "string" ? body.partNumber.trim() : "";
    if (!partNumber || partNumber.length > 200) {
      return bffJson({ id: null });
    }
    const { data, error } = await guard.supabase
      .from(PRODUCTS_TABLE)
      .select("id")
      .eq("part_number", partNumber)
      .limit(1);
    if (error) return bffError(error.message, 500, { code: error.code });
    return bffJson({ id: data?.[0]?.id ?? null });
  }

  if (body.action === "record-adjust") {
    const { quantityBefore, quantityAfter } = body;
    if (
      !isUuid(body.productId) ||
      typeof quantityBefore !== "number" ||
      typeof quantityAfter !== "number" ||
      !Number.isFinite(quantityBefore) ||
      !Number.isFinite(quantityAfter) ||
      typeof body.partNumber !== "string" ||
      typeof body.productName !== "string" ||
      typeof body.shelfNumber !== "string"
    ) {
      return bffError("入力内容を確認してください。", 400);
    }

    const delta = Math.abs(quantityAfter - quantityBefore);
    if (delta === 0) return bffJson({ ok: true, skipped: true });

    const before = await snapshotRow(guard.supabase, PRODUCTS_TABLE, body.productId);
    const { error: updateError } = await guard.supabase
      .from(PRODUCTS_TABLE)
      .update({ quantity: quantityAfter })
      .eq("id", body.productId);
    if (updateError) return bffError(updateError.message, 400, { code: updateError.code });

    const { error } = await guard.supabase.from(STOCK_MOVEMENTS_TABLE).insert({
      product_id: body.productId,
      movement_type: "adjust",
      quantity: delta,
      quantity_before: quantityBefore,
      quantity_after: quantityAfter,
      part_number: body.partNumber.slice(0, 200),
      product_name: body.productName.slice(0, 500),
      shelf_number: body.shelfNumber.slice(0, 200),
      memo: (typeof body.memo === "string" ? body.memo.trim() : "") || "棚卸調整",
    });
    if (error) return bffError(error.message, 400, { code: error.code });

    const after = await snapshotRow(guard.supabase, PRODUCTS_TABLE, body.productId);
    await auditWrite(request, {
      feature: "inventory_count",
      action: "update",
      targetId: body.productId,
      targetName: body.partNumber || body.productName,
      before,
      after: after ?? { quantity: quantityAfter },
      summary: "棚卸調整",
    });
    return bffJson({ ok: true });
  }

  return bffError("不明な操作です。", 400);
}
