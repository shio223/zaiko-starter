/**
 * 棚卸テーブル操作（BFF 経由）
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type {
  InventoryCount,
  InventoryCountFilter,
  InventoryCountWithLines,
} from "@/lib/types/inventory-count";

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

export async function fetchInventoryCounts(): Promise<InventoryCount[]> {
  const res = await authedFetch("/api/bff/inventory-counts");
  const body = await readJson<{ data: InventoryCount[] }>(res);
  return body.data ?? [];
}

export async function fetchInventoryCountById(
  id: string
): Promise<InventoryCountWithLines | null> {
  const params = new URLSearchParams({ id });
  const res = await authedFetch(`/api/bff/inventory-counts?${params}`);
  const body = await readJson<{ data: InventoryCountWithLines | null }>(res);
  return body.data ?? null;
}

/** 棚卸開始：全製品を明細として登録 */
export async function createInventoryCount(input: {
  title: string;
  memo?: string;
}): Promise<InventoryCountWithLines> {
  const res = await authedFetch("/api/bff/inventory-counts", {
    method: "POST",
    body: JSON.stringify(input),
  });
  const body = await readJson<{ data: InventoryCountWithLines }>(res);
  return body.data;
}

export async function updateInventoryCountLine(
  countId: string,
  lineId: string,
  countedQuantity: number
): Promise<void> {
  const res = await authedFetch(`/api/bff/inventory-counts/${encodeURIComponent(countId)}`, {
    method: "PATCH",
    body: JSON.stringify({ lineId, countedQuantity }),
  });
  await readJson<{ ok?: boolean }>(res);
}

/** 棚卸確定：全体を1 RPC（service_role）で原子的に確定 */
export async function completeInventoryCount(id: string): Promise<void> {
  const res = await authedFetch(`/api/inventory/counts/${encodeURIComponent(id)}/complete`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  await readJson<{ ok?: boolean }>(res);
}

export async function deleteInventoryCount(id: string): Promise<void> {
  const res = await authedFetch(`/api/bff/inventory-counts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await readJson<{ ok?: boolean }>(res);
}

export function filterInventoryCounts(
  counts: InventoryCount[],
  filter: InventoryCountFilter
): InventoryCount[] {
  return counts.filter((c) => {
    if (filter.title && !c.title.toLowerCase().includes(filter.title.toLowerCase())) {
      return false;
    }
    if (filter.status && c.status !== filter.status) {
      return false;
    }
    if (filter.dateFrom && c.count_date < filter.dateFrom) {
      return false;
    }
    if (filter.dateTo && c.count_date > filter.dateTo) {
      return false;
    }
    return true;
  });
}

export function getInventoryCountStatusLabel(status: string): string {
  return status === "completed" ? "確定" : "実施中";
}
