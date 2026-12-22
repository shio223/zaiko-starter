/**
 * SmartPass手入力の検証。
 * 金額規則はCSV取込と同じ。発注金額は標準金額の75%だけを使う。
 */

import { isRegisterableSmartpassItem } from "@/lib/smartpass/catalog";
import {
  orderAmountFromStandard,
  parseSmartpassAmountInput,
} from "@/lib/smartpass/csv-import";

export type SmartpassManualSiblingSnapshot = {
  id: string;
  updatedAt: string;
  standardAmount: string;
  orderAmount: string;
};

export type SmartpassManualEditInput = {
  productId: string;
  itemId: string | null;
  parentPartNumber: string;
  modelNumber: string;
  modelName: string;
  standardAmount: string;
  expectedUpdatedAt: string | null;
  expectedExistingItemId: string | null;
  expectedParentPartNumber: string;
  expectedModelNumber: string;
  expectedModelName: string;
  expectedStandardAmount: string;
  expectedOrderAmount: string;
  expectedSiblings: SmartpassManualSiblingSnapshot[];
  expectedAmountItemCount: number;
  expectedLinkedCount: number;
  expectedManualLinkCount: number;
};

export const SMARTPASS_MANUAL_CONFLICT =
  "他の端末またはCSV取込によってデータが更新されました。最新情報を確認してください。";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readSmartpassManualEdit(body: unknown): SmartpassManualEditInput {
  if (!body || typeof body !== "object") {
    throw new Error("リクエスト形式が不正です。");
  }
  const input = body as Record<string, unknown>;
  const productId = String(input.productId ?? "");
  const itemIdRaw = input.itemId == null ? "" : String(input.itemId);
  if (!UUID_RE.test(productId)) throw new Error("在庫商品が不正です。");
  if (itemIdRaw !== "" && !UUID_RE.test(itemIdRaw)) {
    throw new Error("SmartPass明細が不正です。");
  }
  const parentPartNumber = readField(input.parentPartNumber, "親品番");
  const modelNumber = readField(input.modelNumber, "型式番号");
  const modelName = readField(input.modelName, "型式名称");
  if (
    !isRegisterableSmartpassItem({
      parent_part_number: parentPartNumber,
      model_number: modelNumber,
      model_name: modelName,
    })
  ) {
    throw new Error("親品番、型式番号、型式名称を入力してください。");
  }
  if (
    parentPartNumber !== parentPartNumber.trim() ||
    modelNumber !== modelNumber.trim() ||
    modelName !== modelName.trim()
  ) {
    throw new Error("前後に空白があるため保存しません。");
  }
  const standardAmount = String(input.standardAmount ?? "");
  const parsed = parseSmartpassAmountInput(standardAmount);
  if (parsed.kind === "error") {
    throw new Error(
      parsed.reason === "scale"
        ? "標準金額の小数第3位以下に数値があるため、丸めずに止めています。"
        : "標準金額を数値として読めません。"
    );
  }
  if (parsed.kind === "value" && orderAmountFromStandard(parsed.value) === null) {
    throw new Error(
      "発注金額を標準金額の75%として小数第2位まで正確に計算できないため、丸めずに止めています。"
    );
  }
  const expectedUpdatedAtRaw =
    input.expectedUpdatedAt == null ? "" : String(input.expectedUpdatedAt);
  if (itemIdRaw !== "" && expectedUpdatedAtRaw === "") {
    throw new Error("編集開始時点の更新情報がありません。");
  }
  const expectedExistingRaw =
    input.expectedExistingItemId == null ? "" : String(input.expectedExistingItemId);
  if (itemIdRaw !== "" && expectedExistingRaw !== "") {
    throw new Error("更新の確認情報が不正です。");
  }
  if (expectedExistingRaw !== "" && !UUID_RE.test(expectedExistingRaw)) {
    throw new Error("新規登録の確認情報が不正です。");
  }
  if (itemIdRaw === "" && expectedExistingRaw === "" && expectedUpdatedAtRaw !== "") {
    throw new Error("新規登録の確認情報が不正です。");
  }
  if (itemIdRaw === "" && expectedExistingRaw !== "" && expectedUpdatedAtRaw === "") {
    throw new Error("編集開始時点の更新情報がありません。");
  }
  const expectedSiblings = readSiblings(input.expectedSiblings);
  const expectedAmountItemCount = readCount(input.expectedAmountItemCount, "対象件数");
  const expectedLinkedCount = readCount(input.expectedLinkedCount, "紐付け件数");
  const expectedManualLinkCount = readCount(input.expectedManualLinkCount, "手動紐付け件数");
  if (
    (itemIdRaw !== "" || expectedExistingRaw !== "") &&
    expectedSiblings.length !== expectedAmountItemCount
  ) {
    throw new Error("対象件数の確認情報が不正です。");
  }
  return {
    productId,
    itemId: itemIdRaw === "" ? null : itemIdRaw,
    parentPartNumber,
    modelNumber,
    modelName,
    standardAmount:
      parsed.kind === "blank" ? "" : parsed.value.toFixed(2),
    expectedUpdatedAt: expectedUpdatedAtRaw === "" ? null : expectedUpdatedAtRaw,
    expectedExistingItemId: expectedExistingRaw === "" ? null : expectedExistingRaw,
    expectedParentPartNumber: readOptionalField(input.expectedParentPartNumber),
    expectedModelNumber: readOptionalField(input.expectedModelNumber),
    expectedModelName: readOptionalField(input.expectedModelName),
    expectedStandardAmount: readOptionalAmount(input.expectedStandardAmount),
    expectedOrderAmount: readOptionalAmount(input.expectedOrderAmount),
    expectedSiblings,
    expectedAmountItemCount,
    expectedLinkedCount,
    expectedManualLinkCount,
  };
}

function readSiblings(value: unknown): SmartpassManualSiblingSnapshot[] {
  if (!Array.isArray(value)) throw new Error("対象明細の確認情報が不正です。");
  return value.map((row) => {
    if (!row || typeof row !== "object") throw new Error("対象明細の確認情報が不正です。");
    const item = row as Record<string, unknown>;
    const id = String(item.id ?? "");
    const updatedAt = String(item.updatedAt ?? "");
    if (!UUID_RE.test(id) || updatedAt === "") {
      throw new Error("対象明細の確認情報が不正です。");
    }
    return {
      id,
      updatedAt,
      standardAmount: readOptionalAmount(item.standardAmount),
      orderAmount: readOptionalAmount(item.orderAmount),
    };
  });
}

function readOptionalField(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string" || value.length > 500) {
    throw new Error("編集開始時点の品番情報が不正です。");
  }
  return value;
}

function readOptionalAmount(value: unknown): string {
  if (value == null || value === "") return "";
  const text = String(value);
  if (!/^[0-9]+(\.[0-9]{1,2})?$/.test(text)) {
    throw new Error("編集開始時点の金額情報が不正です。");
  }
  return text;
}

function readCount(value: unknown, label: string): number {
  const count = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(count) || count < 0 || count > 100000) {
    throw new Error(`${label}の確認情報が不正です。`);
  }
  return count;
}

function readField(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label}の形式が不正です。`);
  if (value.length > 500) throw new Error(`${label}が長すぎます。`);
  return value;
}
