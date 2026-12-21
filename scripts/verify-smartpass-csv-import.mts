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
  readSmartpassCsvImportRequest,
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

const exactScale = extractSmartpassCsv(
  csv([
    "親品番,型式番号,型式名称,標準金額,発注金額",
    "00123,AB-01,部品A,0.0000,0.00",
    "00456,EF-03,部品C,1.2300,1.23",
    "00789,GH-04,部品D,1.001,1.00",
  ])
);
assert(exactScale.rows[0]?.standard_amounts[0] === 0, "0.0000は0円として受け付ける");
assert(exactScale.rows[1]?.standard_amounts[0] === 1.23, "末尾の0を除いて小数第2位なら受け付ける");
assert(exactScale.errorCount === 1, "小数第3位の有効数字はエラーにする");
assert(
  exactScale.errors[0]?.message.includes("小数第3位"),
  "丸めない理由を表示する"
);
assert(exactScale.rows.length === 2, "桁数エラーの行は登録対象にしない");

const history = extractSmartpassCsv(
  csv([
    "行番号,部品番号,部品名称,在庫数,標準単価,親品番",
    '"#1","01013613#24","ﾊﾟｯｷﾝ","46","1,330","01013613#24"',
    '"#2","01013613#24","別名","99","1,330","01013613#24"',
    '"#3","NEW-1","M,新規","1","100","NEW-1"',
    '"#4","P-1","部品","1","0.0000","P-1"',
    '"#5","P-2","部品","1","0.01","P-2"',
  ])
);
assert(history.amountOrigin === "item-history", "単価履歴を判別する");
assert(history.rows[0]?.standard_amounts[0] === 1330, "標準単価のカンマを読む");
assert(history.rows[0]?.order_amounts[0] === 997.5, "発注金額を標準単価の75%にする");
assert(history.rows[0]?.model_number === "01013613#24", "部品番号の記号を残す");
assert(history.rows[2]?.model_name === "M,新規", "部品名称のカンマを残す");
assert(history.rows.some((row) => row.parent_part_number === "P-1" && row.standard_amounts[0] === 0), "単価履歴の0.0000を0円にする");
assert(history.errorCount === 1, "75%が小数第2位に収まらない行はエラー");
assert(!history.rows.some((row) => row.parent_part_number === "P-2"), "計算できない行は金額にしない");
assert(!JSON.stringify(history).includes("46"), "在庫数は読み込まない");

const historyPlan = planSmartpassCsvImport({
  filename: "ItemHistory.csv",
  extract: history,
  catalog: [
    {
      parent_part_number: "01013613#24",
      model_number: "01013613#24",
      model_name: "ﾊﾟｯｷﾝ",
      standard_amount: null,
      order_amount: null,
    },
    {
      parent_part_number: "01013613#24",
      model_number: "OTHER",
      model_name: "カタログ別名",
      standard_amount: 100,
      order_amount: 80,
    },
    {
      parent_part_number: "P-1",
      model_number: "別型式",
      model_name: "既存名称",
      standard_amount: 5,
      order_amount: 4,
    },
  ],
});
assert(historyPlan.newCount === 0, "単価履歴は新規型式を登録しない");
assert(historyPlan.amountUpdateCount === 3, "同じ親品番の既存型式を更新する");
assert(historyPlan.updates[0]?.after_standard_amount === 1330, "変更後の標準金額を出す");
assert(historyPlan.updates[0]?.after_order_amount === 997.5, "変更後の発注金額を出す");
assert(historyPlan.updates[0]?.before_standard_amount === null, "変更前の標準金額を出す");
assert(historyPlan.unmatchedCount === 1, "カタログに無い親品番を報告する");
assert(historyPlan.unmatched[0]?.parent_part_number === "NEW-1", "未一致の親品番を残す");
assert(
  historyPlan.writeRows.every((row) => row.model_name !== "M,新規"),
  "単価履歴の名称では新しい行を作らない"
);
assert(!canStartSmartpassCsvImport(historyPlan), "計算エラーがある単価履歴は開始しない");

const historyConflict = planSmartpassCsvImport({
  filename: "conflict-history.csv",
  extract: extractSmartpassCsv(
    csv([
      "行番号,部品番号,部品名称,在庫数,標準単価,親品番",
      "1,PART-A,名称A,1,100,PARENT",
      "2,PART-B,名称B,1,200,PARENT",
    ])
  ),
  catalog: [
    {
      parent_part_number: "PARENT",
      model_number: "ALIAS",
      model_name: "既存",
      standard_amount: null,
      order_amount: null,
    },
  ],
});
assert(historyConflict.conflictCount === 1, "親品番の中で単価が違うと競合にする");
assert(historyConflict.writeRows.length === 0, "競合した親品番は更新しない");

const sameHistory = planSmartpassCsvImport({
  filename: "same.csv",
  extract: extractSmartpassCsv(
    csv([
      "行番号,部品番号,部品名称,在庫数,標準単価,親品番",
      "1,01013613#24,ﾊﾟｯｷﾝ,46,\"1,330\",01013613#24",
    ])
  ),
  catalog: [
    {
      parent_part_number: "01013613#24",
      model_number: "01013613#24",
      model_name: "ﾊﾟｯｷﾝ",
      standard_amount: 1330,
      order_amount: 997.5,
    },
  ],
});
assert(sameHistory.amountUpdateCount === 0, "同じ金額は更新しない");
assert(sameHistory.registeredCount === 1, "既存の親品番は登録済みとして数える");
assert(sameHistory.newCount === 0, "一致した単価履歴も新規にしない");
assert(sameHistory.unchangedCount === 1, "同じ金額は変更なしに数える");
assert(sameHistory.matchedParentCount === 1, "該当親品番を数える");

const partMatch = planSmartpassCsvImport({
  filename: "part.csv",
  extract: extractSmartpassCsv(
    csv([
      "行番号,部品番号,部品名称,在庫数,標準単価,親品番",
      "1,P-EA05-518#02,部品,0,0.00,1000070556",
    ])
  ),
  catalog: [
    {
      parent_part_number: "1000070556",
      model_number: "1000070556",
      model_name: "親の型式",
      standard_amount: null,
      order_amount: null,
    },
    {
      parent_part_number: "P-EA05-518#02",
      model_number: "P-EA05-518#02",
      model_name: "ﾕﾒﾝｹｲ",
      standard_amount: null,
      order_amount: null,
    },
    {
      parent_part_number: "P-EA05-518#02",
      model_number: "PEA05518#02",
      model_name: "ﾕﾒﾝｹｲ,P-EA05-518#02",
      standard_amount: null,
      order_amount: null,
    },
  ],
});
assert(partMatch.amountUpdateCount === 3, "親品番一致と部品番号一致の既存明細を更新する");
assert(partMatch.parentMatchCount === 1, "親品番一致の明細を分ける");
assert(partMatch.partMatchCount === 2, "部品番号一致の明細を分ける");
assert(partMatch.updates.every((row) => row.after_standard_amount === 0), "0円を更新後に出す");
assert(
  partMatch.updates.filter((row) => row.match_kind === "part").length === 2,
  "部品番号一致をプレビューで区別する"
);
assert(partMatch.newCount === 0, "部品番号一致でも新規登録しない");

const priceClash = planSmartpassCsvImport({
  filename: "clash.csv",
  extract: extractSmartpassCsv(
    csv([
      "行番号,部品番号,部品名称,在庫数,標準単価,親品番",
      "1,PARENT,親,1,100,PARENT",
      "2,PARENT,別親の部品,1,200,OTHER",
    ])
  ),
  catalog: [
    {
      parent_part_number: "PARENT",
      model_number: "PARENT",
      model_name: "既存",
      standard_amount: 50,
      order_amount: 40,
    },
  ],
});
assert(priceClash.conflictCount === 1, "親品番一致と部品番号一致の金額が違うと競合にする");
assert(priceClash.writeRows.length === 0, "金額が食い違う親品番は更新しない");

const blankPrice = planSmartpassCsvImport({
  filename: "blank.csv",
  extract: extractSmartpassCsv(
    csv([
      "行番号,部品番号,部品名称,在庫数,標準単価,親品番",
      "1,01013613#24,ﾊﾟｯｷﾝ,46,,01013613#24",
    ])
  ),
  catalog: [
    {
      parent_part_number: "01013613#24",
      model_number: "01013613#24",
      model_name: "ﾊﾟｯｷﾝ",
      standard_amount: 1330,
      order_amount: 997.5,
    },
  ],
});
assert(blankPrice.missingAmountCount === 1, "空欄の標準単価を金額未取得にする");
assert(blankPrice.writeRows.length === 0, "空欄では既存金額を上書きしない");
assert(blankPrice.errorCount === 0, "空欄だけでは読み込み全体をエラーにしない");

let ratioRejected = false;
try {
  readSmartpassCsvImportRequest({
    filename: "bad-ratio.csv",
    sourceRows: 1,
    skippedBlank: 0,
    duplicateCount: 0,
    errorCount: 0,
    errors: [],
    hasStandardAmountColumn: true,
    hasOrderAmountColumn: true,
    amountOrigin: "item-history",
    rows: [
      {
        parent_part_number: "01013613#24",
        model_number: "01013613#24",
        model_name: "ﾊﾟｯｷﾝ",
        standard_amounts: [1330],
        order_amounts: [1000],
      },
    ],
  });
} catch {
  ratioRejected = true;
}
assert(ratioRejected, "サーバーは75%でない発注金額を拒否する");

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
