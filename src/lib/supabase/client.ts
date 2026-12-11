/**
 * products テーブル操作（BFF 経由）
 *
 * 接続先: 既存プロジェクト「Zaiko STARTER」
 * 認証: 端末解除トークンまたは既存ログイン Cookie（requireAppApiUser）
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import type { Product, ProductFormData } from "@/lib/types/product";

export { isSupabaseConfigured };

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

let productsInflight: Promise<Product[]> | null = null;

/** 全製品を品番順で取得。同時に始まった取得だけをまとめ、完了後の結果は保持しない */
export async function fetchProducts(): Promise<Product[]> {
  if (productsInflight) {
    return productsInflight;
  }
  productsInflight = (async () => {
    const res = await authedFetch("/api/bff/products");
    const body = await readJson<{ data: Product[] }>(res);
    return body.data ?? [];
  })().finally(() => {
    productsInflight = null;
  });
  return productsInflight;
}

/** ID で1件取得（編集画面用） */
export async function fetchProductById(id: string): Promise<Product | null> {
  const res = await authedFetch(`/api/bff/products/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  const body = await readJson<{ data: Product | null }>(res);
  return body.data ?? null;
}

/** 品番の重複チェック（編集時は自分自身を除外） */
export async function isPartNumberTaken(
  partNumber: string,
  excludeId?: string
): Promise<boolean> {
  const trimmed = partNumber.trim();
  if (!trimmed) return false;
  const params = new URLSearchParams({ partNumber: trimmed });
  if (excludeId) params.set("excludeId", excludeId);
  const res = await authedFetch(`/api/bff/products/check-part-number?${params}`);
  const body = await readJson<{ taken: boolean }>(res);
  return Boolean(body.taken);
}

/** 新規登録 */
export async function createProduct(
  product: ProductFormData & { print_count?: number }
): Promise<Product> {
  const payload = {
    ...product,
    print_count: product.print_count ?? 0,
  };
  const res = await authedFetch("/api/bff/products", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const body = await readJson<{ data: Product }>(res);
  return body.data;
}

/** 更新 */
export async function updateProduct(
  id: string,
  product: Partial<ProductFormData & { print_count?: number }>
): Promise<Product> {
  const res = await authedFetch(`/api/bff/products/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(product),
  });
  const body = await readJson<{ data: Product }>(res);
  return body.data;
}

/** 削除 */
export async function deleteProduct(id: string): Promise<void> {
  const res = await authedFetch(`/api/bff/products/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await readJson<{ ok: boolean }>(res);
}
