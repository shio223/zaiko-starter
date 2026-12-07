import {
  bffError,
  bffGuard,
  bffJson,
  clampInt,
  escapeIlikePattern,
  isIsoDate,
} from "@/lib/bff/guard";
import {
  INVENTORY_TRANSACTIONS_SELECT,
  INVENTORY_TRANSACTIONS_TABLE,
} from "@/lib/supabase/inventory-transactions-schema";

const TYPES = new Set(["in", "out", "adjust"]);

/** 入出庫履歴（読取専用・サーバー側フィルタ＋ページング） */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const sp = new URL(request.url).searchParams;
  const partNumber = (sp.get("partNumber") ?? "").trim().slice(0, 200);
  const shelfCode = (sp.get("shelfCode") ?? "").trim().slice(0, 200);
  const transactionType = sp.get("transactionType") ?? "";
  const dateFrom = sp.get("dateFrom") ?? "";
  const dateTo = sp.get("dateTo") ?? "";

  if (transactionType && !TYPES.has(transactionType)) {
    return bffError("transactionType が不正です。", 400);
  }
  if ((dateFrom && !isIsoDate(dateFrom)) || (dateTo && !isIsoDate(dateTo))) {
    return bffError("日付は YYYY-MM-DD で指定してください。", 400);
  }

  const page = clampInt(sp.get("page"), 0, 0, 100000);
  const pageSize = clampInt(sp.get("pageSize"), 50, 1, 1000);
  const from = page * pageSize;
  const to = from + pageSize - 1;

  let query = guard.supabase
    .from(INVENTORY_TRANSACTIONS_TABLE)
    .select(INVENTORY_TRANSACTIONS_SELECT, { count: "exact" })
    .order("transaction_at", { ascending: false });

  if (partNumber) query = query.ilike("part_number", `%${escapeIlikePattern(partNumber)}%`);
  if (shelfCode) query = query.ilike("shelf_code", `%${escapeIlikePattern(shelfCode)}%`);
  if (transactionType) query = query.eq("transaction_type", transactionType);
  if (dateFrom) query = query.gte("transaction_at", `${dateFrom}T00:00:00`);
  if (dateTo) query = query.lte("transaction_at", `${dateTo}T23:59:59.999`);

  const { data, error, count } = await query.range(from, to);
  if (error) return bffError(error.message, 500, { code: error.code });

  return bffJson({ rows: data ?? [], total: count ?? 0, page, pageSize });
}
