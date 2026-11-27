#!/usr/bin/env node
/**
 * products CSV → Supabase 投入スクリプト
 *
 * デフォルトは dry-run（本番投入しない）
 *
 * 使用例:
 *   node scripts/import_products_to_supabase.mjs
 *   node scripts/import_products_to_supabase.mjs --execute
 *   node scripts/import_products_to_supabase.mjs --csv data/products_from_mdb.csv
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DEFAULT_CSV = resolve(ROOT, "data/products_from_mdb.csv");

const CSV_COLUMNS = [
  "shelf_code",
  "supplier",
  "department",
  "part_number",
  "name",
  "quantity",
  "unit_price",
  "reorder_point",
  "note",
  "latest_inventory_count",
  "print_count",
];

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\r") {
      // skip
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function parseNumber(raw, lineNo) {
  const text = String(raw ?? "").trim();
  if (text === "") return 0;
  const num = Number(text.replace(/,/g, ""));
  if (!Number.isFinite(num)) {
    throw new Error(`${lineNo}行目: 数値変換エラー (${text})`);
  }
  return num;
}

function parseCsvRows(text) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  if (rows.length === 0) throw new Error("CSV が空です");

  const headers = rows[0].map((h) => h.trim());
  const missing = CSV_COLUMNS.filter((c) => !headers.includes(c));
  if (missing.length > 0) {
    throw new Error(`CSV ヘッダー不足: ${missing.join(", ")}`);
  }

  const index = Object.fromEntries(headers.map((h, i) => [h, i]));
  const records = [];

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const lineNo = i + 1;
    const get = (key) => (row[index[key]] ?? "").trim();

    const partNumber = get("part_number");
    if (!partNumber) {
      throw new Error(`${lineNo}行目: 品番が空です`);
    }

    records.push({
      shelf_code: get("shelf_code"),
      supplier: get("supplier"),
      department: get("department"),
      part_number: partNumber,
      name: get("name"),
      quantity: parseNumber(get("quantity"), lineNo),
      unit_price: parseNumber(get("unit_price"), lineNo),
      reorder_point: parseNumber(get("reorder_point"), lineNo),
      note: get("note"),
      latest_inventory_count: parseNumber(get("latest_inventory_count"), lineNo),
      print_count: parseInt(get("print_count") || "0", 10),
    });
  }

  return records;
}

function validateRecords(records) {
  const partNumbers = records.map((r) => r.part_number);
  const nullParts = partNumbers.filter((p) => !p).length;
  const emptyNames = records.filter((r) => !r.name).length;
  const counter = new Map();
  for (const p of partNumbers) {
    counter.set(p, (counter.get(p) ?? 0) + 1);
  }
  const duplicates = [...counter.entries()].filter(([, c]) => c > 1);

  const leadingZeroSamples = [];
  for (const r of records) {
    for (const code of [r.shelf_code, r.part_number]) {
      if (code.startsWith("0") && !leadingZeroSamples.includes(code)) {
        leadingZeroSamples.push(code);
      }
      if (leadingZeroSamples.length >= 10) break;
    }
    if (leadingZeroSamples.length >= 10) break;
  }

  return { nullParts, emptyNames, duplicates, leadingZeroSamples };
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const csvArgIndex = args.indexOf("--csv");
  const csvPath = csvArgIndex >= 0 ? resolve(args[csvArgIndex + 1]) : DEFAULT_CSV;

  loadEnvFile(resolve(ROOT, ".env.local"));

  if (!existsSync(csvPath)) {
    console.error(`CSV not found: ${csvPath}`);
    console.error("先に python3 scripts/export_mdb_products.py を実行してください。");
    process.exit(1);
  }

  const csvText = readFileSync(csvPath, "utf8");
  const records = parseCsvRows(csvText);
  const validation = validateRecords(records);

  console.log("\n=== Import Validation ===");
  console.log(`CSV path: ${csvPath}`);
  console.log(`MDB export rows (CSV data): ${records.length}`);
  console.log(`Transformed rows: ${records.length}`);
  console.log(`Supabase ${execute ? "insert" : "dry-run"} target: ${records.length}`);
  console.log(`NULL part_number: ${validation.nullParts}`);
  console.log(`Empty name (Access data): ${validation.emptyNames}`);
  console.log(`Duplicate part_number: ${validation.duplicates.length}`);
  console.log(`Leading-zero samples: ${validation.leadingZeroSamples.join(", ") || "(none in first scan)"}`);

  if (validation.duplicates.length > 0) {
    console.error("\nERROR: 品番重複があるため投入できません:");
    for (const [pn, count] of validation.duplicates.slice(0, 10)) {
      console.error(`  ${pn}: ${count}件`);
    }
    process.exit(1);
  }

  if (!execute) {
    console.log("\nDry-run complete. 本番投入する場合は --execute を付けて実行してください。");
    return;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.error("Supabase env missing (.env.local)");
    process.exit(1);
  }

  const supabase = createClient(url, key);
  const batchSize = 200;
  let inserted = 0;

  for (let i = 0; i < records.length; i += batchSize) {
    const batch = records.slice(i, i + batchSize);
    const { error } = await supabase.from("products").insert(batch);
    if (error) {
      console.error(`Insert failed at batch ${i / batchSize + 1}:`, error.message);
      process.exit(1);
    }
    inserted += batch.length;
    console.log(`Inserted ${inserted}/${records.length}`);
  }

  console.log(`\nDone. Inserted ${inserted} rows into products.`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
