/**
 * 隔離DBだけで SmartPass 手入力の保存と一覧表示を確認する。
 * 本番へは接続しない。
 *
 *   node --experimental-strip-types --import ./scripts/smartpass-ts-loader.mjs \
 *     scripts/verify-smartpass-manual-isolated.mts
 */
import { spawnSync } from "node:child_process";
import {
  buildSmartpassIndex,
  hideExcludedCandidates,
  smartpassCandidatesForPart,
  withManualSmartpassLinks,
  type SmartpassItem,
  type SmartpassManualLink,
} from "../src/lib/smartpass/catalog.ts";
import { readSmartpassManualEdit } from "../src/lib/smartpass/manual-edit.ts";

const HOST = "/tmp/zaiko-smartpass-isolated";
const PORT = "55433";
const PSQL = "/opt/homebrew/opt/postgresql@17/bin/psql";

let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log("OK", message);
    return;
  }
  failed += 1;
  console.error("FAIL", message);
}

function psql(sql: string): string {
  const result = spawnSync(
    PSQL,
    ["-h", HOST, "-p", PORT, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-Atc", sql],
    { encoding: "utf8" }
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || "psql failed");
  }
  return result.stdout.trim();
}

function psqlAllowError(sql: string): { ok: boolean; out: string; err: string } {
  const result = spawnSync(
    PSQL,
    ["-h", HOST, "-p", PORT, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-Atc", sql],
    { encoding: "utf8" }
  );
  return {
    ok: result.status === 0,
    out: (result.stdout || "").trim(),
    err: (result.stderr || "").trim(),
  };
}

function payloadSql(payload: Record<string, unknown>): string {
  return `SELECT public.apply_smartpass_manual_edit('${JSON.stringify(payload).replace(/'/g, "''")}'::jsonb);`;
}

const product = psql(
  "SELECT id || '|' || part_number FROM products WHERE supplier IN ('0802','802','０８０２') ORDER BY part_number LIMIT 1;"
);
const [productId, partNumber] = product.split("|");
assert(Boolean(productId && partNumber), "隔離DBに優先仕入先の在庫がある");

const beforeProducts = psql(
  "SELECT COUNT(*) || '|' || COALESCE(SUM(quantity),0) || '|' || COALESCE(SUM(unit_price),0) || '|' || COALESCE(SUM(stock_amount),0) FROM products;"
);

const parentOnly = readSmartpassManualEdit({
  productId,
  itemId: null,
  parentPartNumber: partNumber,
  modelNumber: "",
  modelName: "",
  standardAmount: "200",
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

const created = JSON.parse(
  psql(
    payloadSql({
      product_id: parentOnly.productId,
      item_id: parentOnly.itemId,
      parent_part_number: parentOnly.parentPartNumber,
      model_number: parentOnly.modelNumber,
      model_name: parentOnly.modelName,
      standard_amount: parentOnly.standardAmount,
      expected_updated_at: parentOnly.expectedUpdatedAt,
      expected_existing_item_id: parentOnly.expectedExistingItemId,
      expected_parent_part_number: parentOnly.expectedParentPartNumber,
      expected_model_number: parentOnly.expectedModelNumber,
      expected_model_name: parentOnly.expectedModelName,
      expected_standard_amount: parentOnly.expectedStandardAmount,
      expected_order_amount: parentOnly.expectedOrderAmount,
      expected_siblings: parentOnly.expectedSiblings,
      expected_amount_item_count: parentOnly.expectedAmountItemCount,
      expected_linked_count: parentOnly.expectedLinkedCount,
      expected_manual_link_count: parentOnly.expectedManualLinkCount,
    })
  )
) as { item_id: string; action: string };

assert(created.action === "create", "親品番だけの新規入力を隔離DBへ保存する");

const saved = psql(
  `SELECT parent_part_number || '|' || model_number || '|' || model_name || '|' || standard_amount || '|' || order_amount || '|' || updated_at FROM smartpass_items WHERE id = '${created.item_id}';`
);
const [savedParent, savedModel, savedName, savedStandard, savedOrder, savedUpdated] = saved.split("|");
assert(savedParent === partNumber, "保存した親品番は入力どおり");
assert(savedModel === "" && savedName === "", "型式番号と型式名称は空のまま残る");
assert(savedStandard === "200.00" && savedOrder === "150.00", "発注金額は標準金額の75%");

const linkCount = psql(
  `SELECT COUNT(*) FROM smartpass_manual_links WHERE product_id = '${productId}' AND smartpass_item_id = '${created.item_id}';`
);
assert(linkCount === "1", "保存した明細を対象の在庫へ手動紐付けする");

const historyCount = psql(
  `SELECT COUNT(*) FROM smartpass_manual_changes WHERE smartpass_item_id = '${created.item_id}' AND action = 'create';`
);
assert(historyCount === "1", "手入力の変更履歴を残す");

const items: SmartpassItem[] = psql(
  "SELECT id || '|' || parent_part_number || '|' || model_number || '|' || model_name || '|' || COALESCE(standard_amount::text,'') || '|' || COALESCE(order_amount::text,'') || '|' || updated_at FROM smartpass_items;"
)
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [id, parent, model, name, standard, order, updated] = line.split("|");
    return {
      id,
      parent_part_number: parent,
      model_number: model,
      model_name: name,
      standard_amount: standard === "" ? null : Number(standard),
      order_amount: order === "" ? null : Number(order),
      updated_at: updated,
    };
  });
const links: SmartpassManualLink[] = psql(
  "SELECT product_id || '|' || smartpass_item_id FROM smartpass_manual_links;"
)
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [product_id, smartpass_item_id] = line.split("|");
    return { product_id, smartpass_item_id };
  });
const index = buildSmartpassIndex(items);
const matched = smartpassCandidatesForPart(partNumber, index);
const itemsById = new Map(items.map((item) => [item.id, item]));
const visible = hideExcludedCandidates(
  productId,
  withManualSmartpassLinks(productId, matched, links, itemsById),
  []
);
assert(
  visible.some((candidate) => candidate.item.id === created.item_id),
  "保存後の一覧照合で親品番だけの明細が出る"
);

const modelOnly = psqlAllowError(
  payloadSql({
    product_id: productId,
    item_id: null,
    parent_part_number: "",
    model_number: "ISO-MODEL-ONLY",
    model_name: "",
    standard_amount: "",
    expected_updated_at: null,
    expected_existing_item_id: null,
    expected_parent_part_number: "",
    expected_model_number: "",
    expected_model_name: "",
    expected_standard_amount: "",
    expected_order_amount: "",
    expected_siblings: [],
    expected_amount_item_count: 0,
    expected_linked_count: 0,
    expected_manual_link_count: 0,
  })
);
assert(modelOnly.ok, "型式番号だけの新規入力を保存する");

const nameOnly = psqlAllowError(
  payloadSql({
    product_id: productId,
    item_id: null,
    parent_part_number: "",
    model_number: "",
    model_name: "ISO-NAME-ONLY",
    standard_amount: "",
    expected_updated_at: null,
    expected_existing_item_id: null,
    expected_parent_part_number: "",
    expected_model_number: "",
    expected_model_name: "",
    expected_standard_amount: "",
    expected_order_amount: "",
    expected_siblings: [],
    expected_amount_item_count: 0,
    expected_linked_count: 0,
    expected_manual_link_count: 0,
  })
);
assert(nameOnly.ok, "型式名称だけの新規入力を保存する");

const emptyAll = psqlAllowError(
  payloadSql({
    product_id: productId,
    item_id: null,
    parent_part_number: "",
    model_number: "",
    model_name: "",
    standard_amount: "",
    expected_updated_at: null,
    expected_existing_item_id: null,
    expected_parent_part_number: "",
    expected_model_number: "",
    expected_model_name: "",
    expected_standard_amount: "",
    expected_order_amount: "",
    expected_siblings: [],
    expected_amount_item_count: 0,
    expected_linked_count: 0,
    expected_manual_link_count: 0,
  })
);
assert(
  !emptyAll.ok && emptyAll.err.includes("いずれかを入力してください"),
  "3項目が空なら理由を返して保存しない"
);

const duplicate = psqlAllowError(
  payloadSql({
    product_id: productId,
    item_id: null,
    parent_part_number: partNumber,
    model_number: "",
    model_name: "",
    standard_amount: "",
    expected_updated_at: null,
    expected_existing_item_id: null,
    expected_parent_part_number: "",
    expected_model_number: "",
    expected_model_name: "",
    expected_standard_amount: "",
    expected_order_amount: "",
    expected_siblings: [],
    expected_amount_item_count: 0,
    expected_linked_count: 0,
    expected_manual_link_count: 0,
  })
);
assert(!duplicate.ok && duplicate.err.includes("更新されました"), "同じ親品番だけの再入力は重複として止める");

const later = JSON.parse(
  psql(
    payloadSql({
      product_id: productId,
      item_id: created.item_id,
      parent_part_number: partNumber,
      model_number: "ISO-LATER-MODEL",
      model_name: "",
      standard_amount: "200.00",
      expected_updated_at: savedUpdated,
      expected_existing_item_id: null,
      expected_parent_part_number: partNumber,
      expected_model_number: "",
      expected_model_name: "",
      expected_standard_amount: "200.00",
      expected_order_amount: "150.00",
      expected_siblings: [
        {
          id: created.item_id,
          updated_at: savedUpdated,
          standard_amount: "200.00",
          order_amount: "150.00",
        },
      ],
      expected_amount_item_count: 1,
      expected_linked_count: 1,
      expected_manual_link_count: 1,
    })
  )
) as { action: string };
assert(later.action === "update", "残りの型式番号を後から保存する");
assert(
  psql(`SELECT model_number FROM smartpass_items WHERE id = '${created.item_id}';`) === "ISO-LATER-MODEL",
  "後から入れた型式番号がDBに残る"
);

const leadingZeroProduct = psql(
  "SELECT id || '|' || part_number FROM products WHERE supplier IN ('0802','802','０８０２') AND part_number LIKE '0%' ORDER BY part_number LIMIT 1;"
);
const [zeroProductId, zeroPartNumber] = leadingZeroProduct.split("|");
assert(Boolean(zeroProductId && zeroPartNumber && zeroPartNumber.startsWith("0")), "先頭0の在庫品番がある");

const zeroParent = JSON.parse(
  psql(
    payloadSql({
      product_id: zeroProductId,
      item_id: null,
      parent_part_number: "0811",
      model_number: "",
      model_name: "",
      standard_amount: "",
      expected_updated_at: null,
      expected_existing_item_id: null,
      expected_parent_part_number: "",
      expected_model_number: "",
      expected_model_name: "",
      expected_standard_amount: "",
      expected_order_amount: "",
      expected_siblings: [],
      expected_amount_item_count: 0,
      expected_linked_count: 0,
      expected_manual_link_count: 0,
    })
  )
) as { item_id: string; action: string };
assert(zeroParent.action === "create", "親品番0811だけを空欄金額のまま保存する");

const zeroSaved = psql(
  `SELECT parent_part_number || '|' || model_number || '|' || model_name || '|' || COALESCE(standard_amount::text,'NULL') || '|' || COALESCE(order_amount::text,'NULL') FROM smartpass_items WHERE id = '${zeroParent.item_id}';`
);
assert(zeroSaved === "0811|||NULL|NULL", "先頭の0を残し、未入力金額を0円にしない");

function visibleFor(productIdForList: string, part: string) {
  const liveItems: SmartpassItem[] = psql(
    "SELECT id || '|' || parent_part_number || '|' || model_number || '|' || model_name || '|' || COALESCE(standard_amount::text,'') || '|' || COALESCE(order_amount::text,'') || '|' || updated_at FROM smartpass_items;"
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, parent, model, name, standard, order, updated] = line.split("|");
      return {
        id,
        parent_part_number: parent,
        model_number: model,
        model_name: name,
        standard_amount: standard === "" ? null : Number(standard),
        order_amount: order === "" ? null : Number(order),
        updated_at: updated,
      };
    });
  const liveLinks: SmartpassManualLink[] = psql(
    "SELECT product_id || '|' || smartpass_item_id FROM smartpass_manual_links;"
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [product_id, smartpass_item_id] = line.split("|");
      return { product_id, smartpass_item_id };
    });
  const liveIndex = buildSmartpassIndex(liveItems);
  const liveMatched = smartpassCandidatesForPart(part, liveIndex);
  const liveById = new Map(liveItems.map((item) => [item.id, item]));
  return hideExcludedCandidates(
    productIdForList,
    withManualSmartpassLinks(productIdForList, liveMatched, liveLinks, liveById),
    []
  );
}

const afterSave = visibleFor(zeroProductId, zeroPartNumber).find(
  (candidate) => candidate.item.id === zeroParent.item_id
);
assert(Boolean(afterSave), "保存直後に該当商品のSmartPass欄へ親品番だけの明細が出る");
assert(afterSave?.item.parent_part_number === "0811", "保存直後の表示でも先頭の0が残る");
assert(afterSave?.item.standard_amount === null && afterSave?.item.order_amount === null, "保存直後の金額は空欄のまま");

const afterReload = visibleFor(zeroProductId, zeroPartNumber).find(
  (candidate) => candidate.item.id === zeroParent.item_id
);
assert(Boolean(afterReload), "再読み込み後も該当商品のSmartPass欄へ親品番だけの明細が出る");
assert(afterReload?.item.parent_part_number === "0811", "再読み込み後も先頭の0が残る");

const matchedPart = JSON.parse(
  psql(
    payloadSql({
      product_id: zeroProductId,
      item_id: null,
      parent_part_number: zeroPartNumber,
      model_number: "",
      model_name: "",
      standard_amount: "",
      expected_updated_at: null,
      expected_existing_item_id: null,
      expected_parent_part_number: "",
      expected_model_number: "",
      expected_model_name: "",
      expected_standard_amount: "",
      expected_order_amount: "",
      expected_siblings: [],
      expected_amount_item_count: 0,
      expected_linked_count: 0,
      expected_manual_link_count: 0,
    })
  )
) as { item_id: string };
const matchedVisible = visibleFor(zeroProductId, zeroPartNumber).find(
  (candidate) => candidate.item.id === matchedPart.item_id
);
assert(
  matchedVisible?.item.parent_part_number === zeroPartNumber,
  "在庫品番と同じ親品番だけの明細も、先頭0を保ったまま表示する"
);

const zeroUpdated = psql(
  `SELECT updated_at FROM smartpass_items WHERE id = '${zeroParent.item_id}';`
);
const laterModel = JSON.parse(
  psql(
    payloadSql({
      product_id: zeroProductId,
      item_id: zeroParent.item_id,
      parent_part_number: "0811",
      model_number: "MODEL-LATER",
      model_name: "",
      standard_amount: "",
      expected_updated_at: zeroUpdated,
      expected_existing_item_id: null,
      expected_parent_part_number: "0811",
      expected_model_number: "",
      expected_model_name: "",
      expected_standard_amount: "",
      expected_order_amount: "",
      expected_siblings: [
        {
          id: zeroParent.item_id,
          updated_at: zeroUpdated,
          standard_amount: "",
          order_amount: "",
        },
      ],
      expected_amount_item_count: 1,
      expected_linked_count: 1,
      expected_manual_link_count: 1,
    })
  )
) as { action: string };
assert(laterModel.action === "update", "親品番だけの明細へ型式番号を後から保存する");
assert(
  psql(
    `SELECT parent_part_number || '|' || model_number || '|' || model_name || '|' || COALESCE(standard_amount::text,'NULL') FROM smartpass_items WHERE id = '${zeroParent.item_id}';`
  ) === "0811|MODEL-LATER||NULL",
  "他のセルを保存しても親品番0811と空欄金額は消えない"
);

const afterProducts = psql(
  "SELECT COUNT(*) || '|' || COALESCE(SUM(quantity),0) || '|' || COALESCE(SUM(unit_price),0) || '|' || COALESCE(SUM(stock_amount),0) FROM products;"
);
assert(beforeProducts === afterProducts, "通常の在庫情報は変わらない");

if (failed > 0) {
  console.error(`failed ${failed}`);
  process.exit(1);
}
console.log("verify-smartpass-manual-isolated: ok");
