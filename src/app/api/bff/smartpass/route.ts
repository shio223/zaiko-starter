import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import type { SmartpassItem, SmartpassManualLink } from "@/lib/smartpass/catalog";
import type { SupabaseClient } from "@supabase/supabase-js";

const NOT_READY = {
  error: "SmartPassのテーブルがまだありません。在庫の品番・数量・金額は変更していません。",
  code: "smartpass_not_ready",
};

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const supabase = createSupabaseAdmin();
  const itemsResult = await fetchAllRows(
    supabase,
    "smartpass_items",
    "id,parent_part_number,model_number,model_name,standard_amount,order_amount,updated_at",
    ["parent_part_number", "model_number", "id"]
  );
  if ("error" in itemsResult) return tableError(itemsResult.error);

  const exclusionsResult = await fetchAllRows(
    supabase,
    "smartpass_exclusions",
    "product_id,smartpass_item_id",
    ["product_id", "smartpass_item_id"]
  );
  if ("error" in exclusionsResult) return tableError(exclusionsResult.error);

  const items: SmartpassItem[] = itemsResult.rows.map((row) => ({
    id: String(row.id ?? ""),
    parent_part_number: String(row.parent_part_number ?? ""),
    model_number: String(row.model_number ?? ""),
    model_name: String(row.model_name ?? ""),
    standard_amount: readAmount(row.standard_amount),
    order_amount: readAmount(row.order_amount),
    updated_at: String(row.updated_at ?? ""),
  }));
  const exclusions = exclusionsResult.rows.map((row) => ({
    product_id: String(row.product_id ?? ""),
    smartpass_item_id: String(row.smartpass_item_id ?? ""),
  }));

  const linksResult = await fetchAllRows(
    supabase,
    "smartpass_manual_links",
    "product_id,smartpass_item_id",
    ["product_id", "smartpass_item_id"]
  );
  const manualLinks: SmartpassManualLink[] =
    "error" in linksResult
      ? []
      : linksResult.rows.map((row) => ({
          product_id: String(row.product_id ?? ""),
          smartpass_item_id: String(row.smartpass_item_id ?? ""),
        }));
  if ("error" in linksResult && !isMissingManualTable(linksResult.error)) {
    return tableError(linksResult.error);
  }

  return NextResponse.json(
    { items, exclusions, manualLinks },
    { headers: { "Cache-Control": "no-store" } }
  );
}

function isMissingManualTable(message: string): boolean {
  return (
    /smartpass_manual_links/i.test(message) &&
    /schema cache|does not exist|relation/i.test(message)
  );
}

function tableError(message: string) {
  if (isMissingSmartpassTable(message)) {
    return NextResponse.json(NOT_READY, { status: 503 });
  }
  return NextResponse.json({ error: message }, { status: 500 });
}

function isMissingSmartpassTable(message: string): boolean {
  return (
    /smartpass_(items|exclusions|imports)/i.test(message) &&
    /schema cache|does not exist|relation/i.test(message)
  );
}

function readAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  return Number.isFinite(amount) ? amount : null;
}

async function fetchAllRows(
  supabase: SupabaseClient,
  table: "smartpass_items" | "smartpass_exclusions" | "smartpass_manual_links",
  columns: string,
  orders: string[]
): Promise<{ rows: Record<string, unknown>[] } | { error: string }> {
  const pageSize = 1000;
  const run = (from: number, to: number, withCount: boolean) => {
    let query = supabase.from(table).select(columns, withCount ? { count: "exact" } : undefined);
    for (const column of orders) {
      query = query.order(column, { ascending: true });
    }
    return query.range(from, to);
  };

  const first = await run(0, pageSize - 1, true);
  if (first.error) return { error: first.error.message };
  const rows = rowsOf(first.data);
  const total = first.count;
  if (typeof total === "number" && total > pageSize) {
    for (let from = pageSize; from < total; from += pageSize) {
      const page = await run(from, from + pageSize - 1, false);
      if (page.error) return { error: page.error.message };
      rows.push(...rowsOf(page.data));
    }
  }
  return { rows };
}

function rowsOf(data: unknown): Record<string, unknown>[] {
  if (!Array.isArray(data)) return [];
  return data.filter((row): row is Record<string, unknown> => {
    return typeof row === "object" && row !== null && !("error" in row && Object.keys(row).length === 1);
  });
}
