/**
 * 入出庫履歴・在庫更新（BFF / 認証付き API 経由）
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type { InventoryTransaction } from "@/lib/types/inventory-transaction";
import type { StockMovement } from "@/lib/types/stock-movement";

function toStockMovement(row: InventoryTransaction): StockMovement {
  return {
    id: row.id,
    product_id: row.product_id,
    movement_type: row.transaction_type,
    quantity: row.transaction_type === "in" ? row.inbound_qty : row.outbound_qty,
    quantity_before: row.previous_stock,
    quantity_after: row.current_stock,
    part_number: row.part_number,
    product_name: "",
    shelf_number: row.shelf_code,
    memo: row.comment,
    performed_at: row.transaction_at,
    created_at: row.created_at,
  };
}

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(
      typeof (data as { error?: string }).error === "string"
        ? (data as { error: string }).error
        : `HTTP ${res.status}`
    );
  }
  return data;
}

async function callInventoryTransactionApi(input: {
  productId?: string;
  partNumber?: string;
  transactionType: "in" | "out";
  quantity: number;
  comment?: string;
}): Promise<InventoryTransaction> {
  const res = await authedFetch("/api/inventory/transactions", {
    method: "POST",
    body: JSON.stringify({
      productId: input.productId,
      partNumber: input.partNumber,
      transactionType: input.transactionType,
      quantity: input.quantity,
      comment: input.comment ?? "",
    }),
  });
  const json = await readJson<{ data?: InventoryTransaction }>(res);
  if (!json.data) {
    throw new Error("入出庫処理に失敗しました。");
  }
  return json.data;
}

export async function fetchStockMovements(): Promise<StockMovement[]> {
  const res = await authedFetch("/api/bff/stock-movements");
  const body = await readJson<{ data: StockMovement[] }>(res);
  return body.data ?? [];
}

type PerformStockMovementInput = {
  productId: string;
  movementType: "in" | "out";
  quantity: number;
  memo?: string;
};

/** 入庫・出庫を実行（API Route → RPC） */
export async function performStockMovement(
  input: PerformStockMovementInput
): Promise<StockMovement> {
  const { productId, movementType, quantity, memo = "" } = input;
  if (quantity <= 0) {
    throw new Error("数量は1以上で入力してください。");
  }
  const row = await callInventoryTransactionApi({
    productId,
    transactionType: movementType,
    quantity,
    comment: memo.trim(),
  });
  return toStockMovement(row);
}

/** 棚卸確定時の在庫調整 */
export async function recordInventoryAdjustment(input: {
  productId: string;
  quantityBefore: number;
  quantityAfter: number;
  partNumber: string;
  productName: string;
  shelfNumber: string;
  memo?: string;
}): Promise<void> {
  const res = await authedFetch("/api/bff/stock-movements", {
    method: "POST",
    body: JSON.stringify({ action: "record-adjust", ...input }),
  });
  await readJson<{ ok?: boolean }>(res);
}

/** KEYENCE取込：品番で入出庫 */
export async function performStockMovementByPartNumber(input: {
  partNumber: string;
  movementType: "in" | "out";
  quantity: number;
  memo?: string;
}): Promise<StockMovement> {
  const trimmed = input.partNumber.trim();
  if (!trimmed) {
    throw new Error("品番が空です。");
  }
  const row = await callInventoryTransactionApi({
    partNumber: trimmed,
    transactionType: input.movementType,
    quantity: input.quantity,
    comment: input.memo?.trim() ?? "",
  });
  return toStockMovement(row);
}

/** 品番存在確認（KEYENCE取込用・読取のみ） */
export async function findProductIdByPartNumber(partNumber: string): Promise<string | null> {
  const trimmed = partNumber.trim();
  if (!trimmed) return null;
  const res = await authedFetch("/api/bff/stock-movements", {
    method: "POST",
    body: JSON.stringify({ action: "find-product-id", partNumber: trimmed }),
  });
  const body = await readJson<{ id: string | null }>(res);
  return body.id ?? null;
}
