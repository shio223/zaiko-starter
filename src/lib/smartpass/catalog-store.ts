import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmartpassCsvCatalogRow } from "@/lib/smartpass/csv-import";

export async function fetchSmartpassCatalogRows(
  supabase: SupabaseClient
): Promise<{ rows: SmartpassCsvCatalogRow[] } | { error: string }> {
  const pageSize = 1000;
  const run = (from: number, to: number, withCount: boolean) =>
    supabase
      .from("smartpass_items")
      .select(
        "parent_part_number,model_number,model_name,standard_amount,order_amount",
        withCount ? { count: "exact" } : undefined
      )
      .order("parent_part_number", { ascending: true })
      .order("model_number", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);

  const first = await run(0, pageSize - 1, true);
  if (first.error) return { error: first.error.message };
  const rows = catalogRowsOf(first.data);
  const total = first.count;
  if (typeof total === "number" && total > pageSize) {
    for (let from = pageSize; from < total; from += pageSize) {
      const page = await run(from, from + pageSize - 1, false);
      if (page.error) return { error: page.error.message };
      rows.push(...catalogRowsOf(page.data));
    }
  }
  return { rows };
}

export function smartpassCatalogStamp(rows: SmartpassCsvCatalogRow[]): string {
  const lines = rows
    .map((row) =>
      [
        row.parent_part_number,
        row.model_number,
        row.model_name,
        amountStamp(row.standard_amount),
        amountStamp(row.order_amount),
      ].join("|")
    )
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return createHash("md5").update(lines.join("\n")).digest("hex");
}

export function isMissingSmartpassImportSupport(message: string): boolean {
  return (
    /smartpass_(items|imports)|apply_smartpass_csv_import|updated_count/i.test(message) &&
    /schema cache|does not exist|could not find|relation|function/i.test(message)
  );
}

function catalogRowsOf(data: unknown): SmartpassCsvCatalogRow[] {
  if (!Array.isArray(data)) return [];
  const rows: SmartpassCsvCatalogRow[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    rows.push({
      parent_part_number: String(row.parent_part_number ?? ""),
      model_number: String(row.model_number ?? ""),
      model_name: String(row.model_name ?? ""),
      standard_amount: readAmount(row.standard_amount),
      order_amount: readAmount(row.order_amount),
    });
  }
  return rows;
}

function readAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function amountStamp(value: number | null): string {
  return value === null ? "" : value.toFixed(2);
}
