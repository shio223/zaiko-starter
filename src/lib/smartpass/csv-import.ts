/**
 * SmartPass CSVの読み込み。
 * 列番号ではなくヘッダー名で、親品番・型式番号・型式名称・標準金額・発注金額だけを取る。
 * 販売単価は見ない。品番と型式名称は原文のまま残す。
 */

import {
  isRegisterableSmartpassItem,
  parseCsvRecords,
  safeImportFilename,
  type SmartpassItem,
} from "@/lib/smartpass/catalog";

export const SMARTPASS_CSV_HEADERS = {
  parent: "親品番",
  model: "型式番号",
  name: "型式名称",
  standard: "標準金額",
  order: "発注金額",
} as const;

export const SMARTPASS_CSV_MAX_BYTES = 20 * 1024 * 1024;
export const SMARTPASS_CSV_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const SMARTPASS_CSV_MAX_SOURCE_ROWS = 100000;
export const SMARTPASS_CSV_MAX_UNIQUE_ROWS = 80000;
export const SMARTPASS_CSV_PREVIEW_LIMIT = 50;
export const SMARTPASS_CSV_UPDATE_PREVIEW_LIMIT = 100;
export const SMARTPASS_CSV_ISSUE_LIMIT = 20;

const AMOUNT_MAX = 999999999999.99;

export type SmartpassCsvIssue = {
  line: number;
  message: string;
};

export type SmartpassCsvExtractedRow = {
  parent_part_number: string;
  model_number: string;
  model_name: string;
  standard_amounts: number[];
  order_amounts: number[];
};

export type SmartpassCsvExtract = {
  sourceRows: number;
  skippedBlank: number;
  duplicateCount: number;
  errorCount: number;
  errors: SmartpassCsvIssue[];
  hasStandardAmountColumn: boolean;
  hasOrderAmountColumn: boolean;
  rows: SmartpassCsvExtractedRow[];
};

export type SmartpassCsvCatalogRow = {
  parent_part_number: string;
  model_number: string;
  model_name: string;
  standard_amount: number | null;
  order_amount: number | null;
};

export type SmartpassCsvAmountChange = {
  parent_part_number: string;
  model_number: string;
  model_name: string;
  before_standard_amount: number | null;
  after_standard_amount: number | null;
  before_order_amount: number | null;
  after_order_amount: number | null;
};

export type SmartpassCsvPlanRow = {
  parent_part_number: string;
  model_number: string;
  model_name: string;
  standard_amount: number | null;
  order_amount: number | null;
  apply_standard: boolean;
  apply_order: boolean;
  expected_exists: boolean;
  expected_standard_amount: number | null;
  expected_order_amount: number | null;
};

export type SmartpassCsvPlan = {
  filename: string;
  sourceRowCount: number;
  newCount: number;
  registeredCount: number;
  amountUpdateCount: number;
  duplicateCount: number;
  errorCount: number;
  conflictCount: number;
  hasStandardAmountColumn: boolean;
  hasOrderAmountColumn: boolean;
  errors: SmartpassCsvIssue[];
  conflicts: SmartpassCsvExtractedRow[];
  preview: SmartpassCsvExtractedRow[];
  updates: SmartpassCsvAmountChange[];
  writeRows: SmartpassCsvPlanRow[];
};

export function decodeSmartpassCsvBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) {
    throw new Error("CSVが空です。");
  }
  if (bytes.byteLength > SMARTPASS_CSV_MAX_BYTES) {
    throw new Error("CSVが大きすぎます。20MB以下のファイルを選んでください。");
  }

  const hasBom =
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf;
  const body = hasBom ? bytes.subarray(3) : bytes;

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    try {
      return new TextDecoder("shift_jis", { fatal: true }).decode(body);
    } catch {
      throw new Error("CSVの文字コードをUTF-8またはCP932として読めませんでした。");
    }
  }
}

export function extractSmartpassCsv(text: string): SmartpassCsvExtract {
  const records = parseCsvRecords(text);
  if (records.length === 0) {
    throw new Error("CSVにヘッダーがありません。");
  }

  const header = records[0];
  const parentIndex = header.indexOf(SMARTPASS_CSV_HEADERS.parent);
  const modelIndex = header.indexOf(SMARTPASS_CSV_HEADERS.model);
  const nameIndex = header.indexOf(SMARTPASS_CSV_HEADERS.name);
  if (parentIndex < 0 || modelIndex < 0 || nameIndex < 0) {
    throw new Error("CSVに親品番、型式番号、型式名称がありません。");
  }

  const standardIndex = header.indexOf(SMARTPASS_CSV_HEADERS.standard);
  const orderIndex = header.indexOf(SMARTPASS_CSV_HEADERS.order);
  const unique = new Map<string, SmartpassCsvExtractedRow>();
  const errors: SmartpassCsvIssue[] = [];
  let sourceRows = 0;
  let skippedBlank = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  for (let i = 1; i < records.length; i += 1) {
    const record = records[i];
    sourceRows += 1;
    if (sourceRows > SMARTPASS_CSV_MAX_SOURCE_ROWS) {
      throw new Error("CSVの行数が多すぎます。");
    }

    const parent = record[parentIndex] ?? "";
    const model = record[modelIndex] ?? "";
    const name = record[nameIndex] ?? "";
    if (parent === "" && model === "" && name === "") {
      skippedBlank += 1;
      continue;
    }

    const line = i + 1;
    if (!isRegisterableSmartpassItem({
      parent_part_number: parent,
      model_number: model,
      model_name: name,
    })) {
      errorCount += 1;
      pushIssue(errors, line, "親品番、型式番号、型式名称のいずれかが空です。");
      continue;
    }
    if (hasEdgeSpace(parent) || hasEdgeSpace(model) || hasEdgeSpace(name)) {
      errorCount += 1;
      pushIssue(errors, line, "親品番、型式番号、型式名称の前後に空白があります。");
      continue;
    }

    const standard = readAmountCell(
      standardIndex < 0 ? null : (record[standardIndex] ?? "")
    );
    const order = readAmountCell(
      orderIndex < 0 ? null : (record[orderIndex] ?? "")
    );
    if (standard.kind === "error") {
      errorCount += 1;
      pushIssue(errors, line, "標準金額を数値として読めません。");
      continue;
    }
    if (order.kind === "error") {
      errorCount += 1;
      pushIssue(errors, line, "発注金額を数値として読めません。");
      continue;
    }

    const key = tripleKey(parent, model, name);
    const existing = unique.get(key);
    if (!existing) {
      unique.set(key, {
        parent_part_number: parent,
        model_number: model,
        model_name: name,
        standard_amounts: standard.kind === "value" ? [standard.value] : [],
        order_amounts: order.kind === "value" ? [order.value] : [],
      });
      continue;
    }

    duplicateCount += 1;
    if (standard.kind === "value") addDistinct(existing.standard_amounts, standard.value);
    if (order.kind === "value") addDistinct(existing.order_amounts, order.value);
  }

  if (unique.size > SMARTPASS_CSV_MAX_UNIQUE_ROWS) {
    throw new Error("取り込む組み合わせが多すぎます。");
  }

  return {
    sourceRows,
    skippedBlank,
    duplicateCount,
    errorCount,
    errors,
    hasStandardAmountColumn: standardIndex >= 0,
    hasOrderAmountColumn: orderIndex >= 0,
    rows: [...unique.values()],
  };
}

export function readSmartpassCsvImportRequest(body: unknown): {
  filename: string;
  extract: SmartpassCsvExtract;
} {
  if (!body || typeof body !== "object") {
    throw new Error("リクエスト形式が不正です。");
  }
  const input = body as Record<string, unknown>;
  const filename = safeImportFilename(String(input.filename ?? ""));
  const extract = readExtract(input);
  return { filename, extract };
}

export function readSmartpassCsvImportCommit(body: unknown): {
  filename: string;
  extract: SmartpassCsvExtract;
  requestId: string;
  expectedCatalogStamp: string;
} {
  const parsed = readSmartpassCsvImportRequest(body);
  const input = body as Record<string, unknown>;
  const requestId = String(input.requestId ?? "");
  const expectedCatalogStamp = String(input.expectedCatalogStamp ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new Error("取り込み識別子が不正です。");
  }
  if (!/^[0-9a-f]{32}$/.test(expectedCatalogStamp)) {
    throw new Error("確認時点のカタログ情報が不正です。先にCSVを選び直してください。");
  }
  if (parsed.extract.errorCount > 0) {
    throw new Error("エラーがあるため、取り込みを止めています。");
  }
  return { ...parsed, requestId, expectedCatalogStamp };
}

export function smartpassCsvPayloadBytes(payload: unknown): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

export function assertSmartpassCsvPayloadSize(payload: unknown): void {
  if (smartpassCsvPayloadBytes(payload) > SMARTPASS_CSV_MAX_PAYLOAD_BYTES) {
    throw new Error(
      "送信データが大きすぎます。登録は始めていません。ファイルを分けるか、管理者に連絡してください。"
    );
  }
}

export function planSmartpassCsvImport(input: {
  filename: string;
  extract: SmartpassCsvExtract;
  catalog: SmartpassCsvCatalogRow[];
}): SmartpassCsvPlan {
  const catalog = new Map<string, SmartpassCsvCatalogRow>();
  for (const row of input.catalog) {
    catalog.set(
      tripleKey(row.parent_part_number, row.model_number, row.model_name),
      row
    );
  }

  const conflicts: SmartpassCsvExtractedRow[] = [];
  const updates: SmartpassCsvAmountChange[] = [];
  const writeRows: SmartpassCsvPlanRow[] = [];
  let newCount = 0;
  let registeredCount = 0;
  let amountUpdateCount = 0;
  let conflictCount = 0;

  for (const row of input.extract.rows) {
    const standardConflict = row.standard_amounts.length > 1;
    const orderConflict = row.order_amounts.length > 1;
    if (standardConflict || orderConflict) {
      conflictCount += 1;
      if (conflicts.length < SMARTPASS_CSV_ISSUE_LIMIT) conflicts.push(row);
      continue;
    }

    const csvStandard = row.standard_amounts[0] ?? null;
    const csvOrder = row.order_amounts[0] ?? null;
    const existing = catalog.get(
      tripleKey(row.parent_part_number, row.model_number, row.model_name)
    );

    if (!existing) {
      newCount += 1;
      writeRows.push({
        parent_part_number: row.parent_part_number,
        model_number: row.model_number,
        model_name: row.model_name,
        standard_amount: csvStandard,
        order_amount: csvOrder,
        apply_standard: csvStandard !== null,
        apply_order: csvOrder !== null,
        expected_exists: false,
        expected_standard_amount: null,
        expected_order_amount: null,
      });
      continue;
    }

    registeredCount += 1;
    const applyStandard =
      csvStandard !== null && !sameAmount(existing.standard_amount, csvStandard);
    const applyOrder =
      csvOrder !== null && !sameAmount(existing.order_amount, csvOrder);
    if (!applyStandard && !applyOrder) continue;

    amountUpdateCount += 1;
    const change: SmartpassCsvAmountChange = {
      parent_part_number: row.parent_part_number,
      model_number: row.model_number,
      model_name: row.model_name,
      before_standard_amount: existing.standard_amount,
      after_standard_amount: applyStandard ? csvStandard : existing.standard_amount,
      before_order_amount: existing.order_amount,
      after_order_amount: applyOrder ? csvOrder : existing.order_amount,
    };
    if (updates.length < SMARTPASS_CSV_UPDATE_PREVIEW_LIMIT) updates.push(change);
    writeRows.push({
      parent_part_number: row.parent_part_number,
      model_number: row.model_number,
      model_name: row.model_name,
      standard_amount: applyStandard ? csvStandard : existing.standard_amount,
      order_amount: applyOrder ? csvOrder : existing.order_amount,
      apply_standard: applyStandard,
      apply_order: applyOrder,
      expected_exists: true,
      expected_standard_amount: existing.standard_amount,
      expected_order_amount: existing.order_amount,
    });
  }

  return {
    filename: input.filename,
    sourceRowCount: input.extract.sourceRows,
    newCount,
    registeredCount,
    amountUpdateCount,
    duplicateCount: input.extract.duplicateCount,
    errorCount: input.extract.errorCount,
    conflictCount,
    hasStandardAmountColumn: input.extract.hasStandardAmountColumn,
    hasOrderAmountColumn: input.extract.hasOrderAmountColumn,
    errors: input.extract.errors.slice(0, SMARTPASS_CSV_ISSUE_LIMIT),
    conflicts,
    preview: input.extract.rows.slice(0, SMARTPASS_CSV_PREVIEW_LIMIT),
    updates,
    writeRows,
  };
}

export function canStartSmartpassCsvImport(plan: SmartpassCsvPlan): boolean {
  return (
    plan.errorCount === 0 &&
    plan.conflictCount === 0 &&
    plan.newCount + plan.amountUpdateCount > 0
  );
}

export function catalogRowsFromItems(
  items: Array<Pick<SmartpassItem, "parent_part_number" | "model_number" | "model_name" | "standard_amount" | "order_amount">>
): SmartpassCsvCatalogRow[] {
  return items.map((item) => ({
    parent_part_number: item.parent_part_number,
    model_number: item.model_number,
    model_name: item.model_name,
    standard_amount: item.standard_amount,
    order_amount: item.order_amount,
  }));
}

function readExtract(input: Record<string, unknown>): SmartpassCsvExtract {
  const sourceRows = readCount(input.sourceRows, "CSV総行数");
  const skippedBlank = readCount(input.skippedBlank, "空行件数");
  const duplicateCount = readCount(input.duplicateCount, "重複件数");
  const errorCount = readCount(input.errorCount, "エラー件数");
  if (sourceRows > SMARTPASS_CSV_MAX_SOURCE_ROWS) {
    throw new Error("CSVの行数が多すぎます。");
  }
  if (!Array.isArray(input.rows)) {
    throw new Error("抽出した行がありません。");
  }
  if (input.rows.length > SMARTPASS_CSV_MAX_UNIQUE_ROWS) {
    throw new Error("取り込む組み合わせが多すぎます。");
  }

  const rows: SmartpassCsvExtractedRow[] = [];
  const seen = new Set<string>();
  for (const raw of input.rows) {
    const row = readExtractedRow(raw);
    const key = tripleKey(
      row.parent_part_number,
      row.model_number,
      row.model_name
    );
    if (seen.has(key)) {
      throw new Error("同じ3項目が重複したまま送られています。");
    }
    seen.add(key);
    rows.push(row);
  }

  return {
    sourceRows,
    skippedBlank,
    duplicateCount,
    errorCount,
    errors: readIssues(input.errors),
    hasStandardAmountColumn: input.hasStandardAmountColumn === true,
    hasOrderAmountColumn: input.hasOrderAmountColumn === true,
    rows,
  };
}

function readExtractedRow(raw: unknown): SmartpassCsvExtractedRow {
  if (!raw || typeof raw !== "object") {
    throw new Error("抽出した行の形式が不正です。");
  }
  const row = raw as Record<string, unknown>;
  const parent = readText(row.parent_part_number, "親品番");
  const model = readText(row.model_number, "型式番号");
  const name = readText(row.model_name, "型式名称");
  if (
    !isRegisterableSmartpassItem({
      parent_part_number: parent,
      model_number: model,
      model_name: name,
    })
  ) {
    throw new Error("空のカタログは取り込みません。");
  }
  if (hasEdgeSpace(parent) || hasEdgeSpace(model) || hasEdgeSpace(name)) {
    throw new Error("前後に空白がある行があるため、取り込みを止めています。");
  }
  return {
    parent_part_number: parent,
    model_number: model,
    model_name: name,
    standard_amounts: readAmountList(row.standard_amounts, "標準金額"),
    order_amounts: readAmountList(row.order_amounts, "発注金額"),
  };
}

function readAmountCell(
  raw: string | null
): { kind: "blank" } | { kind: "value"; value: number } | { kind: "error" } {
  if (raw === null) return { kind: "blank" };
  const trimmed = raw.trim();
  if (trimmed === "") return { kind: "blank" };

  const normalized = trimmed
    .replace(/[￥¥]/g, "")
    .replace(/,/g, "")
    .replace(/\s/g, "");
  if (!/^[0-9]+(\.[0-9]{1,2})?$/.test(normalized)) {
    return { kind: "error" };
  }
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > AMOUNT_MAX) {
    return { kind: "error" };
  }
  return { kind: "value", value };
}

function readAmountList(raw: unknown, label: string): number[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${label}の形式が不正です。`);
  }
  const values: number[] = [];
  for (const item of raw) {
    if (typeof item !== "number" || !Number.isFinite(item) || item < 0 || item > AMOUNT_MAX) {
      throw new Error(`${label}の形式が不正です。`);
    }
    addDistinct(values, item);
  }
  return values;
}

function readIssues(raw: unknown): SmartpassCsvIssue[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error("エラー一覧の形式が不正です。");
  }
  const issues: SmartpassCsvIssue[] = [];
  for (const item of raw.slice(0, SMARTPASS_CSV_ISSUE_LIMIT)) {
    if (!item || typeof item !== "object") continue;
    const issue = item as Record<string, unknown>;
    const line = typeof issue.line === "number" ? issue.line : 0;
    const message = typeof issue.message === "string" ? issue.message : "";
    if (message) issues.push({ line, message });
  }
  return issues;
}

function readCount(raw: unknown, label: string): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new Error(`${label}が不正です。`);
  }
  return raw;
}

function readText(raw: unknown, label: string): string {
  if (typeof raw !== "string") {
    throw new Error(`${label}の形式が不正です。`);
  }
  if (raw.length > 500) {
    throw new Error(`${label}が長すぎます。`);
  }
  return raw;
}

function addDistinct(values: number[], value: number): void {
  if (!values.some((item) => sameAmount(item, value))) values.push(value);
}

function sameAmount(left: number | null, right: number | null): boolean {
  if (left === null || right === null) return left === right;
  return Math.abs(left - right) < 0.001;
}

function tripleKey(parent: string, model: string, name: string): string {
  return JSON.stringify([parent, model, name]);
}

function hasEdgeSpace(value: string): boolean {
  return value.startsWith(" ") || value.endsWith(" ");
}

function pushIssue(errors: SmartpassCsvIssue[], line: number, message: string): void {
  if (errors.length < SMARTPASS_CSV_ISSUE_LIMIT) {
    errors.push({ line, message });
  }
}
