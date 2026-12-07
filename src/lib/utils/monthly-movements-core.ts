/**
 * 月別移動量の純粋ロジック（ブラウザ / サーバー共通。Supabase には触れない）
 *
 * 入庫 = SUM(inbound_qty) / 出庫 = SUM(outbound_qty)
 * adjust（automatic_adjustment）は入庫・出庫に含めない。
 */
import type { MonthlyMovementRow } from "@/lib/types/monthly-movement";

export type RpcMonthlyRow = {
  year_month: string;
  part_number: string;
  product_name: string;
  shelf_number: string;
  in_quantity: number | string;
  out_quantity: number | string;
  net_quantity: number | string;
};

export type MonthlyTransactionRow = {
  transaction_at: string;
  part_number: string;
  shelf_code: string;
  inbound_qty: number;
  outbound_qty: number;
};

export type ProductLookup = Map<string, { name: string; shelf_code: string }>;

export function toMonthlyRow(row: RpcMonthlyRow): MonthlyMovementRow {
  return {
    yearMonth: row.year_month,
    part_number: row.part_number,
    product_name: row.product_name ?? "",
    shelf_number: row.shelf_number ?? "",
    in_quantity: Number(row.in_quantity),
    out_quantity: Number(row.out_quantity),
    net_quantity: Number(row.net_quantity),
  };
}

/** Asia/Tokyo の年月文字列 YYYY-MM */
export function toTokyoYearMonth(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/** 年月の Asia/Tokyo 開始〜翌月開始（UTC ISO） */
export function tokyoMonthUtcRange(yearMonth: string): { from: string; toExclusive: string } {
  const [yStr, mStr] = yearMonth.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  // JST 00:00 = UTC 前日 15:00
  const from = new Date(Date.UTC(y, m - 1, 1, -9, 0, 0));
  const toExclusive = new Date(Date.UTC(y, m, 1, -9, 0, 0));
  return { from: from.toISOString(), toExclusive: toExclusive.toISOString() };
}

export function aggregateRows(
  transactions: MonthlyTransactionRow[],
  products: ProductLookup,
  productNameFilter: string
): MonthlyMovementRow[] {
  const map = new Map<
    string,
    {
      yearMonth: string;
      part_number: string;
      shelf_from_tx: string;
      in_quantity: number;
      out_quantity: number;
    }
  >();

  for (const t of transactions) {
    const yearMonth = toTokyoYearMonth(t.transaction_at);
    const key = `${yearMonth}|${t.part_number}`;
    const existing = map.get(key) ?? {
      yearMonth,
      part_number: t.part_number,
      shelf_from_tx: t.shelf_code || "",
      in_quantity: 0,
      out_quantity: 0,
    };
    existing.in_quantity += Number(t.inbound_qty);
    existing.out_quantity += Number(t.outbound_qty);
    if (!existing.shelf_from_tx && t.shelf_code) {
      existing.shelf_from_tx = t.shelf_code;
    }
    map.set(key, existing);
  }

  const nameQuery = productNameFilter.trim().toLowerCase();
  const rows: MonthlyMovementRow[] = [];

  for (const item of map.values()) {
    const product = products.get(item.part_number);
    const product_name = product?.name ?? "";
    const shelf_number = product?.shelf_code || item.shelf_from_tx || "";

    if (nameQuery && !product_name.toLowerCase().includes(nameQuery)) {
      continue;
    }

    rows.push({
      yearMonth: item.yearMonth,
      part_number: item.part_number,
      product_name,
      shelf_number,
      in_quantity: item.in_quantity,
      out_quantity: item.out_quantity,
      net_quantity: item.in_quantity - item.out_quantity,
    });
  }

  return rows.sort((a, b) => {
    if (a.yearMonth !== b.yearMonth) {
      return b.yearMonth.localeCompare(a.yearMonth);
    }
    return a.part_number.localeCompare(b.part_number);
  });
}
