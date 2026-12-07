import type { SupabaseClient } from "@supabase/supabase-js";
import { bffError, bffGuard, bffJson, escapeIlikePattern, isYearMonth } from "@/lib/bff/guard";
import {
  INVENTORY_TRANSACTIONS_TABLE,
} from "@/lib/supabase/inventory-transactions-schema";
import { PRODUCTS_TABLE } from "@/lib/supabase/products-schema";
import type { MonthlyMovementFilter, MonthlyMovementRow } from "@/lib/types/monthly-movement";
import {
  aggregateRows,
  toMonthlyRow,
  tokyoMonthUtcRange,
  toTokyoYearMonth,
  type MonthlyTransactionRow,
  type ProductLookup,
  type RpcMonthlyRow,
} from "@/lib/utils/monthly-movements-core";

const PAGE = 1000;
const IN_CHUNK = 200;

async function fetchTransactions(
  supabase: SupabaseClient,
  filter: MonthlyMovementFilter
): Promise<MonthlyTransactionRow[]> {
  let from = 0;
  const all: MonthlyTransactionRow[] = [];

  while (true) {
    let query = supabase
      .from(INVENTORY_TRANSACTIONS_TABLE)
      .select("transaction_at,part_number,shelf_code,inbound_qty,outbound_qty")
      .order("transaction_at", { ascending: true })
      .range(from, from + PAGE - 1);

    if (filter.yearMonth) {
      const range = tokyoMonthUtcRange(filter.yearMonth);
      query = query.gte("transaction_at", range.from).lt("transaction_at", range.toExclusive);
    }
    if (filter.partNumber) {
      query = query.ilike("part_number", `%${escapeIlikePattern(filter.partNumber)}%`);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);

    const page = (data ?? []) as MonthlyTransactionRow[];
    all.push(...page);
    if (page.length < PAGE) break;
    from += PAGE;
  }
  return all;
}

async function fetchProductLookup(
  supabase: SupabaseClient,
  partNumbers: string[]
): Promise<ProductLookup> {
  const map: ProductLookup = new Map();
  const unique = [...new Set(partNumbers.filter(Boolean))];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const { data, error } = await supabase
      .from(PRODUCTS_TABLE)
      .select("part_number,name,shelf_code")
      .in("part_number", unique.slice(i, i + IN_CHUNK));
    if (error) throw new Error(error.message);
    for (const p of data ?? []) {
      map.set(p.part_number as string, {
        name: (p.name as string) ?? "",
        shelf_code: (p.shelf_code as string) ?? "",
      });
    }
  }
  return map;
}

async function viaRpc(
  supabase: SupabaseClient,
  filter: MonthlyMovementFilter
): Promise<MonthlyMovementRow[] | null> {
  const { data, error } = await supabase.rpc("get_monthly_movements", {
    p_year_month: filter.yearMonth || null,
    p_part_number: filter.partNumber || null,
    p_product_name: filter.productName || null,
  });
  if (error) {
    if (error.code === "PGRST202" || error.message.includes("Could not find the function")) {
      return null;
    }
    throw new Error(error.message);
  }
  return ((data ?? []) as RpcMonthlyRow[]).map(toMonthlyRow);
}

/** 年月一覧（新しい順）。RPC 未作成時は取引日時から抽出 */
async function fetchMonths(supabase: SupabaseClient): Promise<string[]> {
  const { data, error } = await supabase.rpc("get_monthly_movement_months");
  if (!error) {
    return ((data ?? []) as { year_month: string }[]).map((r) => r.year_month);
  }
  if (error.code !== "PGRST202" && !error.message.includes("Could not find the function")) {
    throw new Error(error.message);
  }

  let from = 0;
  const months = new Set<string>();
  while (true) {
    const { data: rows, error: qErr } = await supabase
      .from(INVENTORY_TRANSACTIONS_TABLE)
      .select("transaction_at")
      .order("transaction_at", { ascending: false })
      .range(from, from + PAGE - 1);
    if (qErr) throw new Error(qErr.message);
    const page = rows ?? [];
    for (const row of page) {
      months.add(toTokyoYearMonth(row.transaction_at as string));
    }
    if (page.length < PAGE) break;
    from += PAGE;
  }
  return [...months].sort((a, b) => b.localeCompare(a));
}

/** ?months=1 → 年月一覧 { months } / それ以外 → 集計 { rows } */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);

  if (url.searchParams.get("months") === "1") {
    try {
      return bffJson({ months: await fetchMonths(guard.supabase) });
    } catch (e) {
      return bffError(e instanceof Error ? e.message : "年月の取得に失敗しました。", 500);
    }
  }

  const yearMonth = (url.searchParams.get("yearMonth") ?? "").trim();
  if (yearMonth && !isYearMonth(yearMonth)) {
    return bffError("yearMonth は YYYY-MM で指定してください。", 400);
  }
  const filter: MonthlyMovementFilter = {
    yearMonth,
    partNumber: (url.searchParams.get("partNumber") ?? "").trim().slice(0, 200),
    productName: (url.searchParams.get("productName") ?? "").trim().slice(0, 200),
  };

  try {
    const rpcRows = await viaRpc(guard.supabase, filter);
    if (rpcRows) return bffJson({ rows: rpcRows });

    const transactions = await fetchTransactions(guard.supabase, filter);
    const products = await fetchProductLookup(
      guard.supabase,
      transactions.map((t) => t.part_number)
    );
    return bffJson({ rows: aggregateRows(transactions, products, filter.productName) });
  } catch (e) {
    return bffError(e instanceof Error ? e.message : "集計に失敗しました。", 500);
  }
}
