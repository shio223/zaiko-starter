/**
 * SmartPass手入力の金額規則、手動紐付け、重複防止を読み取り検証する。
 * データベースへは書き込まない。
 *
 *   node --experimental-strip-types --import ./scripts/smartpass-ts-loader.mjs \
 *     scripts/verify-smartpass-manual-edit.mts
 */
import fs from "node:fs";
import {
  buildSmartpassIndex,
  hideExcludedCandidates,
  smartpassCandidatesForPart,
  withManualSmartpassLinks,
  type SmartpassItem,
} from "../src/lib/smartpass/catalog.ts";
import {
  orderAmountFromStandard,
  parseSmartpassAmountInput,
} from "../src/lib/smartpass/csv-import.ts";
import { readSmartpassManualEdit } from "../src/lib/smartpass/manual-edit.ts";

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
  name: string,
  standard: number | null = null
): SmartpassItem {
  return {
    id,
    parent_part_number: parent,
    model_number: model,
    model_name: name,
    standard_amount: standard,
    order_amount: standard === null ? null : orderAmountFromStandard(standard),
    updated_at: "2026-12-21T00:00:00.000Z",
  };
}

const blank = parseSmartpassAmountInput("");
assert(blank.kind === "blank", "空欄は金額未設定のまま");

const zero = parseSmartpassAmountInput("0");
assert(zero.kind === "value" && zero.value === 0, "0円を受け付ける");

const trailing = parseSmartpassAmountInput("0.0000");
assert(trailing.kind === "value" && trailing.value === 0, "0.0000はCSVと同じく0円");

const yen = parseSmartpassAmountInput("¥1,200.50");
assert(yen.kind === "value" && yen.value === 1200.5, "円記号と桁区切りをCSVと同じく読む");

const negative = parseSmartpassAmountInput("-1");
assert(negative.kind === "error", "負の金額は登録しない");

const scale = parseSmartpassAmountInput("1.001");
assert(scale.kind === "error" && scale.reason === "scale", "小数第3位は丸めずに止める");

assert(orderAmountFromStandard(0) === 0, "0円の発注金額は0円");
assert(orderAmountFromStandard(100) === 75, "100円の75%は75円");
assert(orderAmountFromStandard(0.01) === null, "0.01円の75%は小数第2位で表せない");
assert(orderAmountFromStandard(1.2) === 0.9, "1.20円の75%は0.90円");

const productId = "11111111-1111-4111-8111-111111111111";
const itemId = "22222222-2222-4222-8222-222222222222";

try {
  const created = readSmartpassManualEdit({
    productId,
    itemId: null,
    parentPartNumber: "0-AB#01",
    modelNumber: "00A-1",
    modelName: "ﾕﾒﾝｹｲ",
    standardAmount: "0",
    expectedUpdatedAt: null,
    expectedExistingItemId: null,
    expectedParentPartNumber: "",
    expectedModelNumber: "",
    expectedModelName: "",
    expectedStandardAmount: "",
    expectedOrderAmount: "",
    expectedSiblings: [],
    expectedAmountItemCount: 0,
    expectedLinkedCount: 0,
    expectedManualLinkCount: 0,
  });
  assert(created.parentPartNumber === "0-AB#01", "先頭の0と記号を残す");
  assert(created.standardAmount === "0.00", "0円は0.00として渡す");
} catch (error) {
  assert(false, `0円の新規入力を受け付ける: ${error instanceof Error ? error.message : error}`);
}

try {
  const parentOnly = readSmartpassManualEdit({
    productId,
    itemId: null,
    parentPartNumber: "PARENT-ONLY",
    modelNumber: "",
    modelName: "",
    standardAmount: "",
    expectedUpdatedAt: null,
    expectedExistingItemId: null,
    expectedParentPartNumber: "",
    expectedModelNumber: "",
    expectedModelName: "",
    expectedStandardAmount: "",
    expectedOrderAmount: "",
    expectedSiblings: [],
    expectedAmountItemCount: 0,
    expectedLinkedCount: 0,
    expectedManualLinkCount: 0,
  });
  assert(parentOnly.parentPartNumber === "PARENT-ONLY", "親品番だけの新規入力を受け付ける");
  assert(parentOnly.modelNumber === "" && parentOnly.modelName === "", "型式番号と型式名称は空のまま渡す");
} catch (error) {
  assert(false, `親品番だけの新規入力を受け付ける: ${error instanceof Error ? error.message : error}`);
}

try {
  readSmartpassManualEdit({
    productId,
    itemId: null,
    parentPartNumber: "",
    modelNumber: "",
    modelName: "",
    standardAmount: "100",
    expectedUpdatedAt: null,
    expectedExistingItemId: null,
    expectedParentPartNumber: "",
    expectedModelNumber: "",
    expectedModelName: "",
    expectedStandardAmount: "",
    expectedOrderAmount: "",
    expectedSiblings: [],
    expectedAmountItemCount: 0,
    expectedLinkedCount: 0,
    expectedManualLinkCount: 0,
  });
  assert(false, "3項目が空の新規入力を拒否する");
} catch (error) {
  assert(
    error instanceof Error && error.message.includes("いずれかを入力"),
    "3項目が空の新規入力を拒否する"
  );
}

try {
  readSmartpassManualEdit({
    productId,
    itemId,
    parentPartNumber: "P1",
    modelNumber: "M1",
    modelName: "N1",
    standardAmount: "-5",
    expectedUpdatedAt: "2026-12-21T00:00:00.000Z",
    expectedExistingItemId: null,
    expectedParentPartNumber: "P1",
    expectedModelNumber: "M1",
    expectedModelName: "N1",
    expectedStandardAmount: "",
    expectedOrderAmount: "",
    expectedSiblings: [{
      id: itemId,
      updatedAt: "2026-12-21T00:00:00.000Z",
      standardAmount: "",
      orderAmount: "",
    }],
    expectedAmountItemCount: 1,
    expectedLinkedCount: 1,
    expectedManualLinkCount: 0,
  });
  assert(false, "負の金額を拒否する");
} catch {
  assert(true, "負の金額を拒否する");
}

try {
  readSmartpassManualEdit({
    productId,
    itemId,
    parentPartNumber: "P1",
    modelNumber: "M1",
    modelName: "N1",
    standardAmount: "0.01",
    expectedUpdatedAt: "2026-12-21T00:00:00.000Z",
    expectedExistingItemId: null,
    expectedParentPartNumber: "P1",
    expectedModelNumber: "M1",
    expectedModelName: "N1",
    expectedStandardAmount: "",
    expectedOrderAmount: "",
    expectedSiblings: [{
      id: itemId,
      updatedAt: "2026-12-21T00:00:00.000Z",
      standardAmount: "",
      orderAmount: "",
    }],
    expectedAmountItemCount: 1,
    expectedLinkedCount: 1,
    expectedManualLinkCount: 0,
  });
  assert(false, "75%が正確に計算できない金額を拒否する");
} catch {
  assert(true, "75%が正確に計算できない金額を拒否する");
}

try {
  readSmartpassManualEdit({
    productId,
    itemId,
    parentPartNumber: " P1",
    modelNumber: "M1",
    modelName: "N1",
    standardAmount: "",
    expectedUpdatedAt: "2026-12-21T00:00:00.000Z",
    expectedExistingItemId: null,
    expectedParentPartNumber: "P1",
    expectedModelNumber: "M1",
    expectedModelName: "N1",
    expectedStandardAmount: "",
    expectedOrderAmount: "",
    expectedSiblings: [{
      id: itemId,
      updatedAt: "2026-12-21T00:00:00.000Z",
      standardAmount: "",
      orderAmount: "",
    }],
    expectedAmountItemCount: 1,
    expectedLinkedCount: 1,
    expectedManualLinkCount: 0,
  });
  assert(false, "前後の空白がある親品番を拒否する");
} catch {
  assert(true, "前後の空白がある親品番を拒否する");
}

const original = item(itemId, "PARENT-1", "MODEL-1", "NAME-1", 100);
const renamed = item(itemId, "PARENT-CHANGED", "MODEL-CHANGED", "NAME-1", 100);
const indexBefore = buildSmartpassIndex([original]);
const autoBefore = smartpassCandidatesForPart("PARENT-1", indexBefore);
assert(autoBefore.length === 1 && autoBefore[0]?.relation === "parent", "変更前は親品番の自動照合で出る");

const indexAfter = buildSmartpassIndex([renamed]);
const autoAfter = smartpassCandidatesForPart("PARENT-1", indexAfter);
assert(autoAfter.length === 0, "親品番を変えると自動照合だけでは外れる");

const kept = withManualSmartpassLinks(
  productId,
  autoAfter,
  [{ product_id: productId, smartpass_item_id: itemId }],
  new Map([[itemId, renamed]])
);
assert(kept.length === 1 && kept[0]?.relation === "manual", "手動紐付けなら品番変更後も残る");
assert(kept[0]?.item.parent_part_number === "PARENT-CHANGED", "表示する親品番は変更後の値");

const alreadyAuto = withManualSmartpassLinks(
  productId,
  autoBefore,
  [{ product_id: productId, smartpass_item_id: itemId }],
  new Map([[itemId, original]])
);
assert(
  alreadyAuto.length === 1 && alreadyAuto[0]?.relation === "parent",
  "自動照合で既に出ている明細は手動扱いにしない"
);

const hidden = hideExcludedCandidates(productId, kept, [
  { product_id: productId, smartpass_item_id: itemId },
]);
assert(hidden.length === 0, "個別除外は手動紐付けにも効く");

const sql = fs.readFileSync("supabase/migrations/051_smartpass_manual_edit.sql", "utf8");
const partialSql = fs.readFileSync("supabase/migrations/053_smartpass_manual_partial_fields.sql", "utf8");
assert(partialSql.includes("parent_part_number <> ''"), "部分入力用の制約を用意している");
assert(partialSql.includes("v_parent = '' AND v_model = '' AND v_name = ''"), "保存関数は3項目のどれかがあれば受け付ける");
assert(partialSql.includes("v_existing.parent_part_number = ''"), "空の親品番では金額を他行へ広げない");
assert(sql.includes("smartpass_manual_links"), "手動紐付け表を用意している");
assert(sql.includes("smartpass_manual_changes"), "手入力履歴表を用意している");
assert(sql.includes("apply_smartpass_manual_edit"), "手入力RPCを用意している");
assert(sql.includes("v_standard * 0.75"), "サーバー側で75%を計算する");
assert(sql.includes("parent_part_number = v_existing.parent_part_number"), "同じ親品番へ金額を広げる");
assert(!/DELETE FROM public\.smartpass_items/i.test(sql), "SmartPass明細を一括削除しない");
assert(sql.includes("ON DELETE RESTRICT"), "明細削除で紐付けが消えない");

const csvSql = fs.readFileSync("supabase/migrations/050_smartpass_csv_import.sql", "utf8");
assert(!/DELETE FROM public\.smartpass_items/i.test(csvSql), "CSV取込も明細を削除しない");
assert(csvSql.includes("ON CONFLICT (parent_part_number, model_number, model_name)"), "CSV取込は同一明細を重複登録しない");

if (failed > 0) {
  console.error(`failed ${failed}`);
  process.exit(1);
}
console.log("all passed");
