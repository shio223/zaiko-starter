/**
 * SmartPassのCSV解析と完全一致・推定一致の読み取り検証。
 * データベースへは書き込まない。
 *
 *   node --experimental-strip-types scripts/verify-smartpass-match.mts \
 *     --csv "/path/to.csv" --products /path/to-products.csv
 */
import fs from "node:fs";
import {
  assertSmartpassImportTarget,
  buildSmartpassImportSql,
  buildSmartpassIndex,
  estimatedSmartpassCandidates,
  exactSmartpassCandidates,
  hideExcludedCandidates,
  isHyphenOnlyDifference,
  isRegisterableSmartpassItem,
  isSmartpassPrioritySupplier,
  parseCsvRecords,
  parseSmartpassCsv,
  smartpassCandidatesForPart,
  stripSmartpassHyphens,
  validateSmartpassImportRows,
  type SmartpassItem,
} from "../src/lib/smartpass/catalog.ts";

let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log("OK", message);
    return;
  }
  failed += 1;
  console.error("FAIL", message);
}

function item(
  id: string,
  parent: string,
  model: string,
  name: string
): SmartpassItem {
  return {
    id,
    parent_part_number: parent,
    model_number: model,
    model_name: name,
    standard_amount: null,
    order_amount: null,
    updated_at: "",
  };
}

function runUnitChecks() {
  assert(stripSmartpassHyphens("0160-702") === "0160702", "先頭の0を残してハイフンだけ外す");
  assert(isHyphenOnlyDifference("AY-1W08", "AY1W08"), "ハイフンの有無だけを推定一致にする");
  assert(!isHyphenOnlyDifference("4F12V01052P1", "4F12V01050P1"), "数字が違う品番は推定一致にしない");
  assert(!isHyphenOnlyDifference("P-EB12-957", "P-EB12-957K"), "末尾の英字が違う品番は推定一致にしない");
  assert(!isHyphenOnlyDifference("ＡＢ-1", "AB-1"), "全角半角の違いは推定一致にしない");
  assert(!isHyphenOnlyDifference("ab-12", "AB-12"), "英字の大小は推定一致にしない");

  const rows = [
    item("2", "P", "P", "両方"),
    item("1", "P", "P-OTHER", "親だけ"),
    item("3", "OTHER", "P", "型式だけ"),
    item("4", "P-H", "PH", "ハイフン"),
  ];
  const relations = smartpassCandidatesForPart("P", buildSmartpassIndex(rows)).map(
    (candidate) => candidate.relation
  );
  assert(relations.join(",") === "both,model,parent", "型式番号の完全一致を親品番より前に並べる");
  const withHyphen = smartpassCandidatesForPart("P-H", buildSmartpassIndex(rows));
  assert(
    withHyphen.map((candidate) => `${candidate.relation}:${candidate.item.id}`).join(",") === "parent:4,estimated:4"
      ? false
      : withHyphen.filter((candidate) => candidate.item.id === "4").length === 1 &&
          withHyphen.some((candidate) => candidate.item.id === "4" && candidate.relation === "parent"),
    "完全一致の行を推定一致として重複表示しない"
  );

  const estimated = estimatedSmartpassCandidates("AB-12", [
    item("e", "AB12", "AB12", "推定"),
    item("d", "AB-13", "AB-13", "数字違い"),
    item("k", "AB-12K", "AB12K", "末尾の英字"),
    item("x", "AB-12", "ZZ", "完全一致の親"),
  ]);
  assert(estimated.length === 1 && estimated[0].item.id === "e", "完全一致の行は推定に入れない");

  const hidden = hideExcludedCandidates(
    "product-a",
    exactSmartpassCandidates("P", buildSmartpassIndex(rows)),
    [{ product_id: "product-a", smartpass_item_id: "2" }]
  );
  const other = hideExcludedCandidates(
    "product-b",
    exactSmartpassCandidates("P", buildSmartpassIndex(rows)),
    [{ product_id: "product-a", smartpass_item_id: "2" }]
  );
  assert(hidden.every((candidate) => candidate.item.id !== "2"), "除外した製品から候補が消える");
  assert(other.some((candidate) => candidate.item.id === "2"), "他の製品の同じ候補は残る");
  assert(isSmartpassPrioritySupplier("０８０２"), "全角０８０２を優先対象にする");
  assert(!isSmartpassPrioritySupplier("802（別）"), "802（別）は優先対象にしない");
  assert(!isSmartpassPrioritySupplier("1408"), "その他の仕入先は自動対象にしない");

  const imported = buildSmartpassImportSql({
    filename: "/tmp/ZReceiveOrder sample.csv",
    sourceRowCount: 3,
    rows: [
      { parent_part_number: "0160-702", model_number: "0160-702", model_name: "軸受" },
      { parent_part_number: "AB-12", model_number: "AB12", model_name: "推定" },
    ],
  });
  assert(imported.beforeCopy.startsWith("BEGIN;"), "取り込みはトランザクションで始まる");
  assert(imported.afterCopy.trimEnd().endsWith("COMMIT;"), "成功時だけ確定する");
  assert(imported.copyLines.includes("0160-702,0160-702,軸受"), "品番の原文と先頭の0を残す");
  assert(imported.afterCopy.includes("NULL,\n    NULL"), "標準金額と発注金額はNULL");
  assert(
    imported.afterCopy.includes("ON CONFLICT (parent_part_number, model_number, model_name) DO NOTHING"),
    "再取り込みは同じ3項目を追加しない"
  );
  assert(!imported.beforeCopy.includes("UPDATE public.products"), "在庫テーブルを更新しない");
  assert(!imported.afterCopy.includes("UPDATE public.smartpass_items"), "既存の金額を上書きしない");
  assert(!imported.afterCopy.includes("DELETE FROM public.smartpass_exclusions"), "除外を消さない");
  let rejected = false;
  try {
    assertSmartpassImportTarget("host=aws-1-ap-northeast-1.pooler.supabase.com user=postgres.qpnbgxglazsrovsgemqi", false);
  } catch {
    rejected = true;
  }
  assert(rejected, "許可のない本番取り込みを止める");
  assert(
    assertSmartpassImportTarget("host=127.0.0.1 dbname=zaiko_smartpass_local", false) === "local",
    "ローカルDBは取り込み対象にできる"
  );
  let duplicateRejected = false;
  try {
    validateSmartpassImportRows([
      { parent_part_number: "A", model_number: "B", model_name: "C" },
      { parent_part_number: "A", model_number: "B", model_name: "C" },
    ]);
  } catch {
    duplicateRejected = true;
  }
  assert(duplicateRejected, "重複した3項目は取り込み前に止める");
}

function digitSequence(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    const folded = code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : ch;
    if (folded >= "0" && folded <= "9") out += folded;
  }
  return out;
}

function widthFold(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    out += code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : ch;
  }
  return out;
}

function stripHyphens(value: string): string {
  return [...value].filter((ch) => !"-\u2010\u2011\u2012\u2013\u2014\u2212\uFE63\uFF0D".includes(ch)).join("");
}

function diffKind(left: string, right: string): "hyphen" | "width" | "case" | "mixed" {
  if (stripHyphens(left) === stripHyphens(right)) return "hyphen";
  const widthLeft = stripHyphens(widthFold(left));
  const widthRight = stripHyphens(widthFold(right));
  if (widthLeft === widthRight) return "width";
  if (widthLeft.toUpperCase() === widthRight.toUpperCase()) return "case";
  return "mixed";
}

function readArg(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) return null;
  return process.argv[index + 1];
}

function loadProducts(path: string) {
  const text = fs.readFileSync(path, "utf8");
  const records = parseCsvRecords(text);
  const start = records[0]?.[0] === "SET" ? 1 : 0;
  const header = records[start];
  const idIndex = header.indexOf("id");
  const supplierIndex = header.indexOf("supplier");
  const partIndex = header.indexOf("part_number");
  const nameIndex = header.indexOf("name");
  return records.slice(start + 1).filter((record) => record[idIndex]).map((record) => ({
    id: record[idIndex] ?? "",
    supplier: record[supplierIndex] ?? "",
    part_number: record[partIndex] ?? "",
    name: record[nameIndex] ?? "",
  }));
}

function survey(csvPath: string, productsPath: string | null) {
  const parsed = parseSmartpassCsv(fs.readFileSync(csvPath, "utf8"));
  console.log("csv_source_rows", parsed.sourceRows);
  console.log("csv_unique_triples", parsed.uniqueTriples);
  console.log("csv_skipped_blank_rows", parsed.skippedBlank);
  console.log("csv_registerable", parsed.registerable.length);
  assert(parsed.sourceRows === 52760, "CSVは52760行");
  assert(parsed.uniqueTriples === 3992, "3項目の重複除外は3992件");
  assert(parsed.registerable.length === 3991, "空行を除いた登録対象は3991件");
  assert(parsed.registerable.every(isRegisterableSmartpassItem), "空のカタログは登録対象に残らない");
  const tripleKeys = new Set(
    parsed.registerable.map((row) =>
      JSON.stringify([row.parent_part_number, row.model_number, row.model_name])
    )
  );
  assert(tripleKeys.size === parsed.registerable.length, "登録対象に3項目の重複がない");

  if (!productsPath) return;

  const products = loadProducts(productsPath);
  const items: SmartpassItem[] = parsed.registerable.map((row, index) => ({
    id: `csv-${index}`,
    parent_part_number: row.parent_part_number,
    model_number: row.model_number,
    model_name: row.model_name,
    standard_amount: null,
    order_amount: null,
    updated_at: "",
  }));
  const index = buildSmartpassIndex(items);
  const priority = products.filter((product) => isSmartpassPrioritySupplier(product.supplier));
  const counts = {
    products: priority.length,
    parent: 0,
    model: 0,
    both: 0,
    none: 0,
    multi: 0,
    estimatedOnly: 0,
    estimatedExtra: 0,
  };
  const supplierCounts = new Map<string, number>();
  const diffCounts = { hyphen: 0, width: 0, case: 0, mixed: 0 };
  let estimatedRows = 0;
  let estimatedOnlySingle = 0;
  const estimatedOnlyExamples: string[] = [];
  const estimatedOnlyMulti: string[] = [];
  const estimatedExtraExamples: string[] = [];
  let digitMismatch = 0;
  let visibleMulti = 0;
  let visibleNone = 0;

  const started = Date.now();
  for (const product of products) {
    if (!isSmartpassPrioritySupplier(product.supplier)) continue;
    smartpassCandidatesForPart(product.part_number, index);
  }
  console.log("priority_match_ms", Date.now() - started);

  for (const product of priority) {
    supplierCounts.set(product.supplier, (supplierCounts.get(product.supplier) ?? 0) + 1);
    const visible = smartpassCandidatesForPart(product.part_number, index);
    const exact = visible.filter((candidate) => candidate.relation !== "estimated");
    const estimated = visible.filter((candidate) => candidate.relation === "estimated");
    if (exact.some((candidate) => candidate.relation === "parent" || candidate.relation === "both")) {
      counts.parent += 1;
    }
    if (exact.some((candidate) => candidate.relation === "model" || candidate.relation === "both")) {
      counts.model += 1;
    }
    if (exact.some((candidate) => candidate.relation === "both")) counts.both += 1;
    if (exact.length === 0) counts.none += 1;
    if (exact.length > 1) counts.multi += 1;
    if (visible.length === 0) visibleNone += 1;
    if (visible.length > 1) visibleMulti += 1;
    if (exact.length === 0 && estimated.length > 0) {
      counts.estimatedOnly += 1;
      if (estimated.length === 1) estimatedOnlySingle += 1;
      if (estimated.length > 1 && estimatedOnlyMulti.length < 4) {
        estimatedOnlyMulti.push(
          `${product.supplier} 品番=${product.part_number} 品名=${product.name} 候補=${estimated.length} ` +
            estimated
              .map((candidate) => `${candidate.item.parent_part_number}/${candidate.item.model_number}/${candidate.item.model_name}`)
              .join(" || ")
        );
      }
    }
    if (exact.length > 0 && estimated.length > 0) counts.estimatedExtra += 1;
    estimatedRows += estimated.length;

    for (const candidate of estimated) {
      const fields: Array<[string, string]> = [];
      if (isHyphenOnlyDifference(product.part_number, candidate.item.parent_part_number)) {
        fields.push(["親品番", candidate.item.parent_part_number]);
      }
      if (isHyphenOnlyDifference(product.part_number, candidate.item.model_number)) {
        fields.push(["型式番号", candidate.item.model_number]);
      }
      for (const [label, value] of fields) {
        if (digitSequence(product.part_number) !== digitSequence(value)) digitMismatch += 1;
        const kind = diffKind(product.part_number, value);
        diffCounts[kind] += 1;
        const line = `${product.supplier} 品番=${product.part_number} 品名=${product.name} 親=${candidate.item.parent_part_number} 型式=${candidate.item.model_number} 名称=${candidate.item.model_name} 一致欄=${label} 差=${kind}`;
        if (exact.length === 0 && estimatedOnlyExamples.length < 8) estimatedOnlyExamples.push(line);
        if (exact.length > 0 && estimatedExtraExamples.length < 6) estimatedExtraExamples.push(line);
      }
    }
  }

  let otherExact = 0;
  for (const product of products) {
    if (isSmartpassPrioritySupplier(product.supplier)) continue;
    if (exactSmartpassCandidates(product.part_number, index).length > 0) otherExact += 1;
  }

  console.log("products", products.length);
  console.log("priority", counts.products);
  for (const [supplier, count] of [...supplierCounts.entries()].sort((a, b) => b[1] - a[1])) {
    console.log("priority_supplier", JSON.stringify(supplier), count);
  }
  console.log("exact_parent", counts.parent);
  console.log("exact_model", counts.model);
  console.log("exact_both", counts.both);
  console.log("exact_none", counts.none);
  console.log("exact_multi", counts.multi);
  console.log("visible_multi", visibleMulti);
  console.log("visible_none", visibleNone);
  console.log("estimated_only_products", counts.estimatedOnly);
  console.log("estimated_only_single", estimatedOnlySingle);
  console.log("estimated_extra_products", counts.estimatedExtra);
  console.log("estimated_rows", estimatedRows);
  console.log("estimated_diff", JSON.stringify(diffCounts));
  console.log("other_supplier_exact_not_shown", otherExact);
  console.log("--- fullwidth supplier matches ---");
  for (const product of priority) {
    if (product.supplier !== "０８０２") continue;
    const exact = exactSmartpassCandidates(product.part_number, index);
    console.log(
      product.part_number,
      product.name,
      exact.map((candidate) => `${candidate.relation}:${candidate.item.parent_part_number}/${candidate.item.model_number}/${candidate.item.model_name}`).join(" || ")
    );
  }
  console.log("--- estimated only examples ---");
  for (const line of estimatedOnlyExamples) console.log(line);
  console.log("--- estimated only multi ---");
  for (const line of estimatedOnlyMulti) console.log(line);
  console.log("--- estimated extra examples ---");
  for (const line of estimatedExtraExamples) console.log(line);
  assert(digitMismatch === 0, "推定一致に数字の違う品番が混ざらない");
  assert(diffCounts.mixed === 0, "推定一致はハイフン・全角半角・英字の大小だけ");
}

runUnitChecks();
const csvPath = readArg("--csv");
const productsPath = readArg("--products");
if (csvPath) survey(csvPath, productsPath);
if (failed > 0) {
  console.error("failed", failed);
  process.exit(1);
}
console.log("smartpass checks passed");
