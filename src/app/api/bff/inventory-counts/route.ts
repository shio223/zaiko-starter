import type { SupabaseClient } from "@supabase/supabase-js";
import { bffError, bffGuard, bffJson, isUuid, readJsonBody } from "@/lib/bff/guard";
import {
  INVENTORY_COUNT_LINES_SELECT,
  INVENTORY_COUNT_LINES_TABLE,
  INVENTORY_COUNTS_SELECT,
  INVENTORY_COUNTS_TABLE,
} from "@/lib/supabase/inventory-counts-schema";
import { PRODUCTS_TABLE } from "@/lib/supabase/products-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow } from "@/lib/operation-log/record";

const PAGE = 1000;
const INSERT_CHUNK = 500;

/** 棚卸1件（明細つき）。存在しなければ null */
async function loadCountWithLines(supabase: SupabaseClient, id: string) {
  const { data: count, error: countError } = await supabase
    .from(INVENTORY_COUNTS_TABLE)
    .select(INVENTORY_COUNTS_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (countError) throw new Error(countError.message);
  if (!count) return null;

  const lines: unknown[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from(INVENTORY_COUNT_LINES_TABLE)
      .select(INVENTORY_COUNT_LINES_SELECT)
      .eq("inventory_count_id", id)
      .order("part_number", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    lines.push(...page);
    if (page.length < PAGE) break;
  }
  return { ...count, lines };
}

/** 一覧、または ?id=<uuid> で1件（明細つき・無ければ data:null） */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const id = new URL(request.url).searchParams.get("id");
  if (id !== null) {
    if (!isUuid(id)) return bffError("棚卸が指定されていません。", 400);
    try {
      return bffJson({ data: await loadCountWithLines(guard.supabase, id) });
    } catch (e) {
      return bffError(e instanceof Error ? e.message : "棚卸の取得に失敗しました。", 500);
    }
  }

  const { data, error } = await guard.supabase
    .from(INVENTORY_COUNTS_TABLE)
    .select(INVENTORY_COUNTS_SELECT)
    .order("count_date", { ascending: false });
  if (error) return bffError(error.message, 500, { code: error.code });

  return bffJson({ data: data ?? [] });
}

/** 棚卸開始：全製品を明細として登録（サーバー側で製品を読み取り、失敗時は作成した棚卸を巻き戻す） */
export async function POST(request: Request) {
  return withBusinessIdempotency(request, "inventory-counts", () => postInventoryCount(request));
}

async function postInventoryCount(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const body = await readJsonBody<{ title?: string; memo?: string }>(request);
  if (!body) return bffError("リクエスト形式が不正です。", 400);

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
  const memo = typeof body.memo === "string" ? body.memo.trim().slice(0, 2000) : "";
  const supabase = guard.supabase;

  type ProductRow = {
    id: string;
    part_number: string;
    name: string;
    shelf_code: string;
    quantity: number;
  };
  const products: ProductRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from(PRODUCTS_TABLE)
      .select("id,part_number,name,shelf_code,quantity")
      .order("part_number", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return bffError(error.message, 500, { code: error.code });
    const page = (data ?? []) as ProductRow[];
    products.push(...page);
    if (page.length < PAGE) break;
  }

  const today = new Date().toISOString().slice(0, 10);
  const { data: count, error: countError } = await supabase
    .from(INVENTORY_COUNTS_TABLE)
    .insert({
      count_date: today,
      title: title || `棚卸 ${today}`,
      status: "in_progress",
      memo,
    })
    .select(INVENTORY_COUNTS_SELECT)
    .single();
  if (countError || !count) {
    return bffError(countError?.message ?? "棚卸の作成に失敗しました。", 400, {
      code: countError?.code,
    });
  }

  const lines = products.map((p) => ({
    inventory_count_id: count.id,
    product_id: p.id,
    part_number: p.part_number,
    product_name: p.name,
    shelf_number: p.shelf_code,
    book_quantity: p.quantity,
    counted_quantity: null,
    variance: null,
    memo: "",
  }));

  for (let i = 0; i < lines.length; i += INSERT_CHUNK) {
    const { error: linesError } = await supabase
      .from(INVENTORY_COUNT_LINES_TABLE)
      .insert(lines.slice(i, i + INSERT_CHUNK));
    if (linesError) {
      // 明細が中途半端な棚卸を残さない（明細は ON DELETE CASCADE）
      await supabase.from(INVENTORY_COUNTS_TABLE).delete().eq("id", count.id);
      return bffError(linesError.message, 400, { code: linesError.code });
    }
  }

  const after = await snapshotRow(supabase, INVENTORY_COUNTS_TABLE, String(count.id));
  await auditWrite(request, {
    feature: "inventory_count",
    action: "create",
    targetId: String(count.id),
    targetName: String((after?.title as string) || title || `棚卸 ${today}`),
    before: null,
    after: after ?? { id: count.id, title: title || `棚卸 ${today}`, status: "in_progress" },
    summary: `棚卸開始（明細 ${products.length}件）`,
  });

  try {
    const result = await loadCountWithLines(supabase, count.id as string);
    if (!result) return bffError("棚卸の作成に失敗しました。", 500);
    return bffJson({ data: result });
  } catch (e) {
    return bffError(e instanceof Error ? e.message : "棚卸の作成に失敗しました。", 500);
  }
}
