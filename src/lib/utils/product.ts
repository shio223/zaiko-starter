import type { Product, ProductFormData, SearchFilter } from "@/lib/types/product";

/** 部分一致検索（大文字小文字を区別しない） */
function matchesField(value: string, query: string): boolean {
  if (!query.trim()) {
    return true;
  }
  return value.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * 在庫リストの検索・絞り込み
 * 入力された条件のみを AND または OR で適用
 */
export function filterProducts(
  products: Product[],
  filter: SearchFilter
): Product[] {
  const conditions = [
    (p: Product) => matchesField(p.part_number, filter.partNumber),
    (p: Product) => matchesField(p.name, filter.productName),
    (p: Product) => {
      const shelf = p.shelf_code == null ? "" : String(p.shelf_code);
      if (!filter.shelfNumber.trim()) return true;
      if (filter.shelfExact) {
        return shelf === filter.shelfNumber;
      }
      return matchesField(shelf, filter.shelfNumber);
    },
    (p: Product) => matchesField(p.supplier, filter.supplier),
    (p: Product) => matchesField(p.department, filter.department),
  ];

  const activeConditions = conditions.filter((_, index) => {
    const fields = [
      filter.partNumber,
      filter.productName,
      filter.shelfNumber,
      filter.supplier,
      filter.department,
    ];
    return fields[index].trim() !== "";
  });

  if (activeConditions.length === 0) {
    return products;
  }

  return products.filter((product) => {
    if (filter.mode === "AND") {
      return activeConditions.every((condition) => condition(product));
    }
    return activeConditions.some((condition) => condition(product));
  });
}

/** 数値を日本語形式で表示（例: 1,200） */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat("ja-JP").format(value);
}

/** 金額表示（例: ¥1,200） */
export function formatCurrency(value: number): string {
  return `¥${formatNumber(value)}`;
}

/** 文字列の昇順。数値化しないので先頭ゼロと英字を保ったまま比べる。 */
export function compareInventoryText(a: string | null | undefined, b: string | null | undefined): number {
  const left = a == null ? "" : String(a);
  const right = b == null ? "" : String(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export type InventorySortKey =
  | "shelf_code"
  | "part_number"
  | "supplier"
  | "department"
  | "name"
  | "quantity"
  | "unit_price"
  | "stock_amount"
  | "reorder_point"
  | "note";

export type InventorySort = {
  key: InventorySortKey;
  direction: "asc" | "desc";
} | null;

const NUMERIC_SORT_KEYS: InventorySortKey[] = [
  "quantity",
  "unit_price",
  "stock_amount",
  "reorder_point",
];

/** 初期表示: 棚番の昇順、同じ棚番なら品番の昇順 */
export function compareByShelfThenPart(a: Product, b: Product): number {
  const shelf = compareInventoryText(a.shelf_code, b.shelf_code);
  if (shelf !== 0) return shelf;
  return compareInventoryText(a.part_number, b.part_number);
}

function compareBySortKey(a: Product, b: Product, key: InventorySortKey): number {
  if (NUMERIC_SORT_KEYS.indexOf(key) >= 0) {
    const left = Number(a[key] ?? 0);
    const right = Number(b[key] ?? 0);
    if (left < right) return -1;
    if (left > right) return 1;
    return compareByShelfThenPart(a, b);
  }
  const text = compareInventoryText(
    a[key] == null ? "" : String(a[key]),
    b[key] == null ? "" : String(b[key])
  );
  if (text !== 0) return text;
  return compareByShelfThenPart(a, b);
}

/** sort が無いときは棚番・品番の昇順。ヘッダー指定時はその列で並べる。 */
export function sortInventoryProducts(
  products: Product[],
  sort: InventorySort = null
): Product[] {
  const next = products.slice();
  next.sort((a, b) => {
    if (!sort) return compareByShelfThenPart(a, b);
    const compared = compareBySortKey(a, b, sort.key);
    return sort.direction === "desc" ? -compared : compared;
  });
  return next;
}

/** 既存データから棚番を重複なく取り出す。文字列のまま扱い、先頭の0は残す。 */
export function distinctShelfCodes(products: Product[]): string[] {
  const set = new Set<string>();
  for (const product of products) {
    if (product.shelf_code == null) continue;
    const shelf = String(product.shelf_code);
    if (shelf === "") continue;
    set.add(shelf);
  }
  return Array.from(set).sort(compareInventoryText);
}

/** DBの製品データを編集フォーム用に変換 */
export function productToFormData(product: Product): ProductFormData {
  return {
    shelf_code: product.shelf_code,
    supplier: product.supplier,
    department: product.department,
    part_number: product.part_number,
    name: product.name,
    quantity: product.quantity,
    unit_price: product.unit_price,
    reorder_point: product.reorder_point,
    note: product.note,
    latest_inventory_count: product.latest_inventory_count,
  };
}

/** 保存前に文字列項目をトリム（品番・棚番は先頭ゼロを保持） */
export function normalizeProductFormData(data: ProductFormData): ProductFormData {
  return {
    ...data,
    shelf_code: data.shelf_code.trim(),
    supplier: data.supplier.trim(),
    department: data.department.trim(),
    part_number: data.part_number.trim(),
    name: data.name.trim(),
    note: data.note.trim(),
  };
}
