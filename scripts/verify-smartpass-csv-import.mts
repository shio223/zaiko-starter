/**
 * SmartPass CSV読み込みの解析と更新計画。データベースへは書き込まない。
 *
 *   node --experimental-strip-types --import ./scripts/smartpass-ts-loader.mjs \
 *     scripts/verify-smartpass-csv-import.mts --csv "/path/to.csv"
 */
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const {
  decodeSmartpassCsvBytes,
  extractSmartpassCsv,
  planSmartpassCsvImport,
  canStartSmartpassCsvImport,
  assertSmartpassCsvPayloadSize,
  readSmartpassCsvImportCommit,
} = await import("../src/lib/smartpass/csv-import.ts");

let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log("OK", message);
    return;
  }
  failed += 1;
  console.error("FAIL", message);
}

function csv(lines: string[]): string {
  return lines.join("\n");
}

const utf8 = csv([
  "親品番,型式番号,型式名称,標準金額,発注金額,販売単価",
  "00123,AB-01,部品A,\"¥1,200\",800,999",
  "00123,AB-01,部品A,1200,800,999",
  "00999,CD-02,部品B,,,500",
]);
const extracted = extractSmartpassCsv(utf8);
assert(extracted.sourceRows === 3, "UTF-8の総行数");
assert(extracted.duplicateCount === 1, "同じ3項目の重複を数える");
assert(extracted.rows.length === 2, "重複は1件にまとめる");
assert(extracted.rows[0]?.parent_part_number === "00123", "先頭の0を残す");
assert(extracted.rows[0]?.model_number === "AB-01", "ハイフンを残す");
assert(extracted.rows[0]?.standard_amounts[0] === 1200, "円記号とカンマを数値にする");
assert(extracted.rows[1]?.standard_amounts.length === 0, "空欄の標準金額は取り込まない");
assert(extracted.rows[1]?.order_amounts.length === 0, "空欄の発注金額は取り込まない");

const noAmountColumns = extractSmartpassCsv(
  csv(["親品番,型式番号,型式名称,販売単価", "00123,AB-01,部品A,999"])
);
assert(!noAmountColumns.hasStandardAmountColumn, "標準金額列がないことを検出する");
assert(noAmountColumns.rows[0]?.standard_amounts.length === 0, "販売単価を標準金額に使わない");
assert(noAmountColumns.rows[0]?.order_amounts.length === 0, "販売単価を発注金額に使わない");

const conflict = extractSmartpassCsv(
  csv([
    "親品番,型式番号,型式名称,標準金額,発注金額",
    "00123,AB-01,部品A,100,50",
    "00123,AB-01,部品A,200,50",
  ])
);
const conflictPlan = planSmartpassCsvImport({
  filename: "conflict.csv",
  extract: conflict,
  catalog: [],
});
assert(conflictPlan.conflictCount === 1, "異なる金額は競合にする");
assert(!canStartSmartpassCsvImport(conflictPlan), "競合があるときは取り込みを始めない");

const updatePlan = planSmartpassCsvImport({
  filename: "update.csv",
  extract: extractSmartpassCsv(
    csv([
      "親品番,型式番号,型式名称,標準金額,発注金額",
      "00123,AB-01,部品A,1500,",
      "00999,CD-02,部品B,,",
    ])
  ),
  catalog: [
    {
      parent_part_number: "00123",
      model_number: "AB-01",
      model_name: "部品A",
      standard_amount: 1200,
      order_amount: 800,
    },
    {
      parent_part_number: "00999",
      model_number: "CD-02",
      model_name: "部品B",
      standard_amount: 300,
      order_amount: 100,
    },
  ],
});
assert(updatePlan.registeredCount === 2, "既存の組み合わせは登録済み");
assert(updatePlan.amountUpdateCount === 1, "有効な金額だけ更新候補にする");
assert(updatePlan.updates[0]?.after_standard_amount === 1500, "標準金額の変更後を出す");
assert(updatePlan.updates[0]?.after_order_amount === 800, "空欄の発注金額は既存を維持する");
assert(updatePlan.newCount === 0, "既存行は新規にしない");

const newPlan = planSmartpassCsvImport({
  filename: "new.csv",
  extract: extractSmartpassCsv(
    csv(["親品番,型式番号,型式名称,標準金額,発注金額", "00-A,X/1,名称 原文,,"])
  ),
  catalog: [],
});
assert(newPlan.newCount === 1, "未登録は新規");
assert(newPlan.writeRows[0]?.standard_amount === null, "新規で金額がなければNULL");
assert(newPlan.writeRows[0]?.model_name === "名称 原文", "型式名称の原文を残す");
assert(newPlan.writeRows[0]?.parent_part_number === "00-A", "記号を残す");

const zeroAndBlank = extractSmartpassCsv(
  csv([
    "親品番,型式番号,型式名称,標準金額,発注金額,販売単価",
    "00123,AB-01,部品A,0,,999",
    "00456,EF-03,部品C,,,999",
  ])
);
assert(zeroAndBlank.rows[0]?.standard_amounts[0] === 0, "0円は金額として残す");
assert(zeroAndBlank.rows[0]?.order_amounts.length === 0, "空欄と0円を区別する");
assert(zeroAndBlank.rows[1]?.standard_amounts.length === 0, "空欄は金額なし");
const missingColumns = extractSmartpassCsv(
  csv(["親品番,型式番号,型式名称,販売単価", "00123,AB-01,部品A,999"])
);
assert(!missingColumns.hasStandardAmountColumn, "金額列なしを検出する");
assert(missingColumns.rows[0]?.standard_amounts.length === 0, "金額列なしは空欄と同じく金額を持たない");

const invalid = extractSmartpassCsv(
  csv(["親品番,型式番号,型式名称,標準金額,発注金額", "00123,AB-01,部品A,abc,100"])
);
assert(invalid.errorCount === 1, "不正な金額はエラーにする");
assert(invalid.rows.length === 0, "不正な金額の行は登録対象にしない");

const yen = extractSmartpassCsv(
  csv(["親品番,型式番号,型式名称,標準金額,発注金額", "00123,AB-01,部品A,\"￥1,200\",\"¥800\""])
);
assert(yen.rows[0]?.standard_amounts[0] === 1200, "全角円記号とカンマを解析する");
assert(yen.rows[0]?.order_amounts[0] === 800, "半角円記号を解析する");

const zeroPlan = planSmartpassCsvImport({
  filename: "zero.csv",
  extract: zeroAndBlank,
  catalog: [
    {
      parent_part_number: "00123",
      model_number: "AB-01",
      model_name: "部品A",
      standard_amount: null,
      order_amount: 50,
    },
  ],
});
assert(zeroPlan.amountUpdateCount === 1, "0円は既存の空金額を更新する");
assert(zeroPlan.updates[0]?.after_standard_amount === 0, "0円を更新後に出す");
assert(zeroPlan.updates[0]?.after_order_amount === 50, "空欄の発注金額は既存を維持する");

let payloadRejected = false;
try {
  assertSmartpassCsvPayloadSize({ blob: "x".repeat(4 * 1024 * 1024) });
} catch {
  payloadRejected = true;
}
assert(payloadRejected, "送信上限を超えたら登録前に止める");

let commitRejected = false;
try {
  readSmartpassCsvImportCommit({
    filename: "a.csv",
    sourceRows: 1,
    skippedBlank: 0,
    duplicateCount: 0,
    errorCount: 1,
    errors: [],
    hasStandardAmountColumn: true,
    hasOrderAmountColumn: true,
    rows: [],
    requestId: "11111111-1111-4111-8111-111111111111",
    expectedCatalogStamp: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
} catch {
  commitRejected = true;
}
assert(commitRejected, "エラー件数がある直接呼び出しを拒否する");

const bom = new Uint8Array([
  0xef,
  0xbb,
  0xbf,
  ...new TextEncoder().encode("親品番,型式番号,型式名称\n001,AA,名前\n"),
]);
assert(extractSmartpassCsv(decodeSmartpassCsvBytes(bom)).rows.length === 1, "UTF-8 BOMを読める");

const cp932 = spawnSync(
  "python3",
  [
    "-c",
    "import sys; sys.stdout.buffer.write('親品番,型式番号,型式名称\\n001,AA,部品\\n'.encode('cp932'))",
  ],
  { encoding: "buffer" }
);
assert(cp932.status === 0, "CP932の試験データを作れる");
const cp932Text = decodeSmartpassCsvBytes(new Uint8Array(cp932.stdout));
assert(extractSmartpassCsv(cp932Text).rows[0]?.model_name === "部品", "CP932を読める");

const csvPathIndex = process.argv.indexOf("--csv");
const csvPath = csvPathIndex >= 0 ? process.argv[csvPathIndex + 1] : null;
if (csvPath) {
  const bytes = fs.readFileSync(csvPath);
  const real = extractSmartpassCsv(decodeSmartpassCsvBytes(new Uint8Array(bytes)));
  console.log("real_source_rows", real.sourceRows);
  console.log("real_unique", real.rows.length);
  console.log("real_duplicates", real.duplicateCount);
  console.log("real_errors", real.errorCount);
  console.log("real_has_standard", real.hasStandardAmountColumn);
  console.log("real_has_order", real.hasOrderAmountColumn);
  console.log("real_sales_price_ignored", !real.hasStandardAmountColumn && !real.hasOrderAmountColumn);
  assert(real.sourceRows > 0, "実CSVを読める");
  assert(real.rows.every((row) => row.parent_part_number && row.model_number && row.model_name), "実CSVの3項目が空でない");
}

if (failed > 0) {
  console.error("failed", failed);
  process.exit(1);
}
console.log("all_ok");
