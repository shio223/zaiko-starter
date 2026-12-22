/**
 * SmartPassのカタログ照合。
 * 画面に出すのは、完全一致と、ハイフンの有無だけが違う推定一致。
 * 推定一致は確認前の候補であり、正しい部品として確定しない。
 * 品番は文字のまま比べ、先頭の0・ハイフン・記号は残す。
 */

export type SmartpassItem = {
  id: string;
  parent_part_number: string;
  model_number: string;
  model_name: string;
  standard_amount: number | null;
  order_amount: number | null;
  updated_at: string;
};

export type SmartpassExclusion = {
  product_id: string;
  smartpass_item_id: string;
};

/** 表示順は両方、型式番号、親品番、ハイフン違いの推定。 */
export type SmartpassRelation = "both" | "parent" | "model" | "estimated" | "manual";

export type SmartpassManualLink = {
  product_id: string;
  smartpass_item_id: string;
};

export type SmartpassCandidate = {
  item: SmartpassItem;
  relation: SmartpassRelation;
};

export const SMARTPASS_PRIORITY_SUPPLIERS = ["0802", "802", "０８０２"] as const;

const PRIORITY = new Set<string>(SMARTPASS_PRIORITY_SUPPLIERS);

const RELATION_RANK: Record<SmartpassRelation, number> = {
  both: 0,
  model: 1,
  parent: 2,
  estimated: 3,
  manual: 4,
};

export function isSmartpassPrioritySupplier(supplier: string): boolean {
  return PRIORITY.has(supplier);
}

export function isRegisterableSmartpassItem(item: {
  parent_part_number: string;
  model_number: string;
  model_name: string;
}): boolean {
  return (
    item.parent_part_number !== "" &&
    item.model_number !== "" &&
    item.model_name !== ""
  );
}

/** 手入力の明細。親品番・型式番号・型式名称のいずれかがあれば一覧に出せる。 */
export function isManualSmartpassItem(item: {
  parent_part_number: string;
  model_number: string;
  model_name: string;
}): boolean {
  return (
    item.parent_part_number !== "" ||
    item.model_number !== "" ||
    item.model_name !== ""
  );
}

export type SmartpassCsvParse = {
  sourceRows: number;
  skippedBlank: number;
  uniqueTriples: number;
  registerable: Array<{
    parent_part_number: string;
    model_number: string;
    model_name: string;
  }>;
};

/** RFC 4180。値の前後空白と先頭の0は削らない。 */
export function parseCsvRecords(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let inQuotes = false;

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function parseSmartpassCsv(text: string): SmartpassCsvParse {
  const records = parseCsvRecords(text);
  if (records.length === 0) {
    throw new Error("CSVにヘッダーがありません。");
  }
  const header = records[0];
  const parentIndex = header.indexOf("親品番");
  const modelIndex = header.indexOf("型式番号");
  const nameIndex = header.indexOf("型式名称");
  if (parentIndex < 0 || modelIndex < 0 || nameIndex < 0) {
    throw new Error("CSVに親品番、型式番号、型式名称がありません。");
  }

  const unique = new Map<
    string,
    { parent_part_number: string; model_number: string; model_name: string }
  >();
  let sourceRows = 0;
  let skippedBlank = 0;

  for (let i = 1; i < records.length; i += 1) {
    const record = records[i];
    sourceRows += 1;
    const triple = {
      parent_part_number: record[parentIndex] ?? "",
      model_number: record[modelIndex] ?? "",
      model_name: record[nameIndex] ?? "",
    };
    if (
      triple.parent_part_number === "" &&
      triple.model_number === "" &&
      triple.model_name === ""
    ) {
      skippedBlank += 1;
      continue;
    }
    const key = JSON.stringify([
      triple.parent_part_number,
      triple.model_number,
      triple.model_name,
    ]);
    if (!unique.has(key)) unique.set(key, triple);
  }

  const registerable = [...unique.values()].filter(isRegisterableSmartpassItem);
  return {
    sourceRows,
    skippedBlank,
    uniqueTriples: unique.size + (skippedBlank > 0 ? 1 : 0),
    registerable,
  };
}

function isSmartpassHyphen(ch: string): boolean {
  return (
    ch === "-" ||
    ch === "\u2010" ||
    ch === "\u2011" ||
    ch === "\u2012" ||
    ch === "\u2013" ||
    ch === "\u2014" ||
    ch === "\u2212" ||
    ch === "\uFE63" ||
    ch === "\uFF0D"
  );
}

/** ハイフン系の記号だけを外す。数字、末尾の英字、全角半角、大文字小文字は残す。 */
export function stripSmartpassHyphens(value: string): string {
  let out = "";
  for (const ch of value) {
    if (!isSmartpassHyphen(ch)) out += ch;
  }
  return out;
}

/** 文字列が違い、外した差がハイフンだけであるとき true。 */
export function isHyphenOnlyDifference(left: string, right: string): boolean {
  if (left === "" || right === "" || left === right) return false;
  const folded = stripSmartpassHyphens(left);
  return folded !== "" && folded === stripSmartpassHyphens(right);
}

export type SmartpassIndex = {
  byParent: Map<string, SmartpassItem[]>;
  byModel: Map<string, SmartpassItem[]>;
  byHyphenParent: Map<string, SmartpassItem[]>;
  byHyphenModel: Map<string, SmartpassItem[]>;
};

export function buildSmartpassIndex(items: SmartpassItem[]): SmartpassIndex {
  const byParent = new Map<string, SmartpassItem[]>();
  const byModel = new Map<string, SmartpassItem[]>();
  const byHyphenParent = new Map<string, SmartpassItem[]>();
  const byHyphenModel = new Map<string, SmartpassItem[]>();
  for (const item of items) {
    if (!isManualSmartpassItem(item)) continue;
    pushItem(byParent, item.parent_part_number, item);
    pushItem(byModel, item.model_number, item);
    pushItem(byHyphenParent, stripSmartpassHyphens(item.parent_part_number), item);
    pushItem(byHyphenModel, stripSmartpassHyphens(item.model_number), item);
  }
  return { byParent, byModel, byHyphenParent, byHyphenModel };
}

function pushItem(map: Map<string, SmartpassItem[]>, key: string, item: SmartpassItem) {
  if (key === "") return;
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

export function exactSmartpassCandidates(
  partNumber: string,
  index: SmartpassIndex
): SmartpassCandidate[] {
  if (partNumber === "") return [];
  const found = new Map<string, SmartpassCandidate>();
  for (const item of index.byParent.get(partNumber) ?? []) {
    const modelHit = item.model_number === partNumber;
    found.set(item.id, { item, relation: modelHit ? "both" : "parent" });
  }
  for (const item of index.byModel.get(partNumber) ?? []) {
    if (found.has(item.id)) continue;
    found.set(item.id, { item, relation: "model" });
  }
  return [...found.values()].sort(compareSmartpassCandidates);
}

/** 完全一致と、ハイフンの有無だけが違う推定一致。同じカタログ行は1回だけ。 */
export function smartpassCandidatesForPart(
  partNumber: string,
  index: SmartpassIndex
): SmartpassCandidate[] {
  const found = new Map<string, SmartpassCandidate>();
  if (partNumber === "") return [];
  for (const item of index.byParent.get(partNumber) ?? []) {
    const modelHit = item.model_number === partNumber;
    found.set(item.id, { item, relation: modelHit ? "both" : "parent" });
  }
  for (const item of index.byModel.get(partNumber) ?? []) {
    if (found.has(item.id)) continue;
    found.set(item.id, { item, relation: "model" });
  }
  const folded = stripSmartpassHyphens(partNumber);
  if (folded !== "") {
    addHyphenCandidates(found, index.byHyphenParent.get(folded), partNumber);
    addHyphenCandidates(found, index.byHyphenModel.get(folded), partNumber);
  }
  return [...found.values()].sort(compareSmartpassCandidates);
}

function addHyphenCandidates(
  found: Map<string, SmartpassCandidate>,
  items: SmartpassItem[] | undefined,
  partNumber: string
) {
  for (const item of items ?? []) {
    if (found.has(item.id)) continue;
    const parentHit = isHyphenOnlyDifference(partNumber, item.parent_part_number);
    const modelHit = isHyphenOnlyDifference(partNumber, item.model_number);
    if (!parentHit && !modelHit) continue;
    found.set(item.id, { item, relation: "estimated" });
  }
}

export function classifySmartpassItem(
  partNumber: string,
  item: SmartpassItem
): SmartpassRelation | null {
  if (partNumber === "") return null;
  const parentExact = item.parent_part_number === partNumber;
  const modelExact = item.model_number === partNumber;
  if (parentExact && modelExact) return "both";
  if (modelExact) return "model";
  if (parentExact) return "parent";
  if (
    isHyphenOnlyDifference(partNumber, item.parent_part_number) ||
    isHyphenOnlyDifference(partNumber, item.model_number)
  ) {
    return "estimated";
  }
  return null;
}

export function compareSmartpassCandidates(a: SmartpassCandidate, b: SmartpassCandidate): number {
  const rank = RELATION_RANK[a.relation] - RELATION_RANK[b.relation];
  if (rank !== 0) return rank;
  return (
    compareText(a.item.parent_part_number, b.item.parent_part_number) ||
    compareText(a.item.model_number, b.item.model_number) ||
    compareText(a.item.model_name, b.item.model_name) ||
    compareText(a.item.id, b.item.id)
  );
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * ハイフンの有無だけが違う行。完全一致の行は含めない。
 * 数字、末尾の英字、全角半角、大文字小文字の違いは含めない。
 */
export function estimatedSmartpassCandidates(
  partNumber: string,
  items: SmartpassItem[]
): SmartpassCandidate[] {
  if (partNumber === "" || stripSmartpassHyphens(partNumber) === "") return [];
  const out: SmartpassCandidate[] = [];
  for (const item of items) {
    if (!isManualSmartpassItem(item)) continue;
    if (item.parent_part_number === partNumber || item.model_number === partNumber) continue;
    const parentEst = isHyphenOnlyDifference(partNumber, item.parent_part_number);
    const modelEst = isHyphenOnlyDifference(partNumber, item.model_number);
    if (!parentEst && !modelEst) continue;
    out.push({ item, relation: "estimated" });
  }
  return out.sort(compareSmartpassCandidates);
}

export function hideExcludedCandidates(
  productId: string,
  candidates: SmartpassCandidate[],
  exclusions: SmartpassExclusion[]
): SmartpassCandidate[] {
  const hidden = new Set<string>();
  for (const exclusion of exclusions) {
    if (exclusion.product_id === productId) hidden.add(exclusion.smartpass_item_id);
  }
  if (hidden.size === 0) return candidates;
  return candidates.filter((candidate) => !hidden.has(candidate.item.id));
}

export function smartpassCandidateTitle(relation: SmartpassRelation): string {
  if (relation === "both") return "親品番と型式番号が一致";
  if (relation === "model") return "型式番号が一致";
  if (relation === "parent") return "親品番が一致";
  if (relation === "manual") return "手動で紐付けた明細";
  return "ハイフンの有無だけが違う候補。正しい部品としては確定していません。";
}

/** 自動照合に無い手動の組だけを足す。除外は呼び出し側で従来どおり隠す。 */
export function withManualSmartpassLinks(
  productId: string,
  candidates: SmartpassCandidate[],
  links: SmartpassManualLink[],
  itemsById: Map<string, SmartpassItem>
): SmartpassCandidate[] {
  const seen = new Set(candidates.map((candidate) => candidate.item.id));
  const extra: SmartpassCandidate[] = [];
  for (const link of links) {
    if (link.product_id !== productId || seen.has(link.smartpass_item_id)) continue;
    const item = itemsById.get(link.smartpass_item_id);
    if (!item) continue;
    seen.add(item.id);
    extra.push({ item, relation: "manual" });
  }
  if (extra.length === 0) return candidates;
  return [...candidates, ...extra];
}

const PRODUCTION_IMPORT_MARKERS = ["qpnbgxglazsrovsgemqi", "pooler.supabase.com"];

/** 取り込み接続先。本番は明示の許可があるときだけ。 */
export function assertSmartpassImportTarget(
  connection: string,
  allowProduction: boolean
): "local" | "production" {
  const value = connection.toLowerCase();
  const production = PRODUCTION_IMPORT_MARKERS.some((marker) => value.includes(marker));
  if (production && !allowProduction) {
    throw new Error("本番データベースへの取り込みは、明示の許可がない限り停止します。");
  }
  if (production) return "production";
  if (value.includes("localhost") || value.includes("127.0.0.1")) return "local";
  throw new Error("接続先はローカルDBか、許可した本番だけです。");
}

export function validateSmartpassImportRows(
  rows: Array<{
    parent_part_number: string;
    model_number: string;
    model_name: string;
  }>
): void {
  if (rows.length === 0) {
    throw new Error("登録対象が0件のため取り込みを止めています。");
  }
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRegisterableSmartpassItem(row)) {
      throw new Error("空のカタログは取り込みません。");
    }
    if (
      hasEdgeSpace(row.parent_part_number) ||
      hasEdgeSpace(row.model_number) ||
      hasEdgeSpace(row.model_name)
    ) {
      throw new Error("前後に空白がある行があるため、取り込みを止めています。");
    }
    const key = JSON.stringify([
      row.parent_part_number,
      row.model_number,
      row.model_name,
    ]);
    if (seen.has(key)) {
      throw new Error("同じ3項目が重複しているため、取り込みを止めています。");
    }
    seen.add(key);
  }
}

function hasEdgeSpace(value: string): boolean {
  return value.startsWith(" ") || value.endsWith(" ");
}

export function safeImportFilename(filePath: string): string {
  const base = filePath.split(/[/\\]/).pop() ?? "";
  if (base.length === 0 || base.length > 200 || /[\r\n\0]/.test(base)) {
    throw new Error("取り込みファイル名が不正です。");
  }
  return base;
}

export function encodeCsvField(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * COPY の前後。失敗時は COMMIT に到達せず、接続終了でロールバックされる。
 * 既存行は ON CONFLICT DO NOTHING のため、金額と id（除外の相手）を上書きしない。
 */
export function buildSmartpassImportSql(input: {
  filename: string;
  sourceRowCount: number;
  rows: Array<{
    parent_part_number: string;
    model_number: string;
    model_name: string;
  }>;
}): { beforeCopy: string; copyLines: string; afterCopy: string } {
  validateSmartpassImportRows(input.rows);
  const filename = sqlLiteral(safeImportFilename(input.filename));
  const beforeCopy = `
BEGIN;
CREATE TEMP TABLE smartpass_import_guard ON COMMIT DROP AS
SELECT
  COUNT(*)::bigint AS product_count,
  COALESCE(SUM(quantity), 0) AS quantity_sum,
  COALESCE(SUM(unit_price), 0) AS unit_price_sum,
  COALESCE(SUM(stock_amount), 0) AS stock_amount_sum
FROM public.products;

CREATE TEMP TABLE smartpass_import_id (id uuid) ON COMMIT DROP;
WITH created AS (
  INSERT INTO public.smartpass_imports (
    source_filename,
    source_row_count,
    unique_count,
    inserted_count,
    skipped_duplicate_count
  ) VALUES (
    ${filename},
    ${input.sourceRowCount},
    ${input.rows.length},
    0,
    0
  )
  RETURNING id
)
INSERT INTO smartpass_import_id SELECT id FROM created;

CREATE TEMP TABLE smartpass_import_stage (
  parent_part_number text NOT NULL,
  model_number text NOT NULL,
  model_name text NOT NULL
) ON COMMIT DROP;

COPY smartpass_import_stage (parent_part_number, model_number, model_name)
FROM STDIN WITH (FORMAT csv);
`.trim();

  const copyLines = input.rows
    .map((row) =>
      [
        encodeCsvField(row.parent_part_number),
        encodeCsvField(row.model_number),
        encodeCsvField(row.model_name),
      ].join(",")
    )
    .join("\n");

  const afterCopy = `
\\.
CREATE TEMP TABLE smartpass_import_result (inserted_count bigint) ON COMMIT DROP;
WITH inserted AS (
  INSERT INTO public.smartpass_items (
    parent_part_number,
    model_number,
    model_name,
    standard_amount,
    order_amount,
    import_id
  )
  SELECT
    stage.parent_part_number,
    stage.model_number,
    stage.model_name,
    NULL,
    NULL,
    import_id.id
  FROM smartpass_import_stage AS stage
  CROSS JOIN smartpass_import_id AS import_id
  ON CONFLICT (parent_part_number, model_number, model_name) DO NOTHING
  RETURNING 1
)
INSERT INTO smartpass_import_result
SELECT COUNT(*) FROM inserted;

UPDATE public.smartpass_imports AS history
SET
  inserted_count = (SELECT inserted_count FROM smartpass_import_result),
  skipped_duplicate_count = (
    (SELECT COUNT(*) FROM smartpass_import_stage)
    - (SELECT inserted_count FROM smartpass_import_result)
  )
WHERE history.id = (SELECT id FROM smartpass_import_id);

DO $$
DECLARE
  before_row record;
  after_count bigint;
  after_quantity numeric;
  after_unit_price numeric;
  after_stock_amount numeric;
BEGIN
  SELECT * INTO before_row FROM smartpass_import_guard;
  SELECT
    COUNT(*)::bigint,
    COALESCE(SUM(quantity), 0),
    COALESCE(SUM(unit_price), 0),
    COALESCE(SUM(stock_amount), 0)
  INTO after_count, after_quantity, after_unit_price, after_stock_amount
  FROM public.products;
  IF after_count IS DISTINCT FROM before_row.product_count
     OR after_quantity IS DISTINCT FROM before_row.quantity_sum
     OR after_unit_price IS DISTINCT FROM before_row.unit_price_sum
     OR after_stock_amount IS DISTINCT FROM before_row.stock_amount_sum THEN
    RAISE EXCEPTION '在庫の件数・数量・単価・在庫金額が変化したため取り込みを取り消します';
  END IF;
END $$;

COMMIT;
`.trim();

  return { beforeCopy, copyLines, afterCopy };
}
