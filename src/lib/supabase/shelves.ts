/**
 * shelves テーブル操作（BFF 経由）
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type { Shelf } from "@/lib/types/shelf";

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

export async function fetchShelves(): Promise<Shelf[]> {
  const res = await authedFetch("/api/bff/shelves");
  const body = await readJson<{ data: Shelf[] }>(res);
  return body.data ?? [];
}

export async function fetchShelfById(id: string): Promise<Shelf | null> {
  const res = await authedFetch(`/api/bff/shelves/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  const body = await readJson<{ data: Shelf | null }>(res);
  return body.data ?? null;
}

export async function isShelfNumberTaken(
  shelfNumber: string,
  excludeId?: string
): Promise<boolean> {
  const trimmed = shelfNumber.trim();
  if (!trimmed) return false;
  const shelves = await fetchShelves();
  return shelves.some(
    (s) => s.shelf_number === trimmed && (!excludeId || s.id !== excludeId)
  );
}

export async function countProductsUsingShelfNumber(
  shelfNumber: string
): Promise<number> {
  const trimmed = shelfNumber.trim();
  if (!trimmed) return 0;
  const params = new URLSearchParams({ shelfNumber: trimmed });
  const res = await authedFetch(`/api/bff/shelves/product-count?${params}`);
  const body = await readJson<{ count: number }>(res);
  return body.count ?? 0;
}

export async function createShelf(
  shelf: Omit<Shelf, "id" | "created_at" | "updated_at">
): Promise<Shelf> {
  const res = await authedFetch("/api/bff/shelves", {
    method: "POST",
    body: JSON.stringify(shelf),
  });
  const body = await readJson<{ data: Shelf }>(res);
  return body.data;
}

export async function updateShelf(
  id: string,
  shelf: Partial<Omit<Shelf, "id" | "created_at" | "updated_at">>
): Promise<Shelf> {
  const res = await authedFetch(`/api/bff/shelves/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(shelf),
  });
  const body = await readJson<{ data: Shelf }>(res);
  return body.data;
}

export async function deleteShelf(id: string): Promise<void> {
  const res = await authedFetch(`/api/bff/shelves/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await readJson<{ ok: boolean }>(res);
}
