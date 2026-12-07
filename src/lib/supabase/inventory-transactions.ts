/**
 * inventory_transactions 読取（BFF 経由）
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type {
  InventoryTransaction,
  InventoryTransactionFilter,
  InventoryTransactionsPage,
} from "@/lib/types/inventory-transaction";

const DEFAULT_PAGE_SIZE = 50;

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

export async function fetchInventoryTransactionsPage(input: {
  filter: InventoryTransactionFilter;
  page?: number;
  pageSize?: number;
}): Promise<InventoryTransactionsPage> {
  const page = input.page ?? 0;
  const pageSize = input.pageSize ?? DEFAULT_PAGE_SIZE;
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  const f = input.filter;
  if (f.partNumber.trim()) params.set("partNumber", f.partNumber.trim());
  if (f.shelfCode.trim()) params.set("shelfCode", f.shelfCode.trim());
  if (f.transactionType) params.set("transactionType", f.transactionType);
  if (f.dateFrom) params.set("dateFrom", f.dateFrom);
  if (f.dateTo) params.set("dateTo", f.dateTo);

  const res = await authedFetch(`/api/bff/inventory-transactions?${params}`);
  const body = await readJson<{
    rows: InventoryTransaction[];
    total: number;
    page: number;
    pageSize: number;
  }>(res);

  return {
    rows: body.rows ?? [],
    total: body.total ?? 0,
    page: body.page ?? page,
    pageSize: body.pageSize ?? pageSize,
  };
}

/** CSV 出力用：条件一致の全件をページング取得 */
export async function fetchAllInventoryTransactions(
  filter: InventoryTransactionFilter
): Promise<InventoryTransaction[]> {
  const pageSize = 1000;
  let page = 0;
  const all: InventoryTransaction[] = [];

  while (true) {
    const result = await fetchInventoryTransactionsPage({
      filter,
      page,
      pageSize,
    });
    all.push(...result.rows);
    if (all.length >= result.total || result.rows.length < pageSize) {
      break;
    }
    page += 1;
  }

  return all;
}

export const inventoryTransactionsPageSize = DEFAULT_PAGE_SIZE;
