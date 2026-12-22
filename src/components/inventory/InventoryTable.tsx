/**
 * 在庫リストの一覧表
 * 黄色ヘッダー・横スクロール対応（iPad向け）
 * SmartPassを閉じているときは画面内の行だけを描画する。
 * 開いているときは候補の行の高さが揃わないため、全行を描画する。
 */
"use client";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Product } from "@/lib/types/product";
import { isBelowReorderPoint } from "@/lib/types/product";
import {
  formatCurrency,
  formatNumber,
  type InventorySort,
  type InventorySortKey,
} from "@/lib/utils/product";
import { AccessButton } from "@/components/ui/AccessButton";
import type { SmartpassPair } from "@/lib/smartpass/client";
import {
  buildSmartpassIndex,
  classifySmartpassItem,
  hideExcludedCandidates,
  isSmartpassPrioritySupplier,
  smartpassCandidateTitle,
  smartpassCandidatesForPart,
  withManualSmartpassLinks,
  type SmartpassCandidate,
  type SmartpassExclusion,
  type SmartpassItem,
  type SmartpassManualLink,
} from "@/lib/smartpass/catalog";
import {
  orderAmountFromStandard,
  parseSmartpassAmountInput,
} from "@/lib/smartpass/csv-import";
import { SMARTPASS_MANUAL_CONFLICT } from "@/lib/smartpass/manual-edit";

type InventoryTableProps = {
  products: Product[];
  catalogProducts: Product[];
  selectedId?: string | null;
  onSelect?: (product: Product) => void;
  sort?: InventorySort;
  onSort?: (key: InventorySortKey) => void;
  smartpassItems: SmartpassItem[];
  smartpassExclusions: SmartpassExclusion[];
  smartpassManualLinks: SmartpassManualLink[];
  smartpassNotice: string | null;
  smartpassBusy?: boolean;
  smartpassAdmin?: boolean;
  onExclude: (pairs: SmartpassPair[]) => void;
  onRestore: (pairs: SmartpassPair[]) => void;
  onSaveSmartpass: (input: {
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
    expectedSiblings: Array<{
      id: string;
      updatedAt: string;
      standardAmount: string;
      orderAmount: string;
    }>;
    expectedAmountItemCount: number;
    expectedLinkedCount: number;
    expectedManualLinkCount: number;
  }) => Promise<void>;
};

type SmartpassBaselineItem = {
  id: string;
  parent: string;
  model: string;
  name: string;
  updatedAt: string;
  standard: string;
  order: string;
};

type SmartpassDraft = {
  productId: string;
  itemId: string | null;
  parent: string;
  model: string;
  name: string;
  standard: string;
  focus: "parent" | "model" | "name" | "standard";
  expectedUpdatedAt: string | null;
  expectedExistingItemId: string | null;
  expectedParentPartNumber: string;
  expectedModelNumber: string;
  expectedModelName: string;
  expectedStandardAmount: string;
  expectedOrderAmount: string;
  expectedSiblings: Array<{
    id: string;
    updatedAt: string;
    standardAmount: string;
    orderAmount: string;
  }>;
  expectedAmountItemCount: number;
  expectedLinkedCount: number;
  expectedManualLinkCount: number;
  baselineItems: SmartpassBaselineItem[];
  baselineLinks: SmartpassManualLink[];
  baselineExclusions: SmartpassExclusion[];
  conflict: boolean;
};

const LEAD_COLUMNS: Array<{ key: InventorySortKey; label: string }> = [
  { key: "shelf_code", label: "棚番" },
  { key: "part_number", label: "品番" },
  { key: "supplier", label: "仕入先" },
  { key: "department", label: "部門" },
  { key: "name", label: "品名" },
];

const TAIL_COLUMNS: Array<{ key: InventorySortKey; label: string }> = [
  { key: "quantity", label: "数量" },
  { key: "unit_price", label: "単価" },
  { key: "stock_amount", label: "在庫金額" },
  { key: "reorder_point", label: "発注点" },
  { key: "note", label: "備考" },
];

const SMARTPASS_HEADERS = ["親品番", "型式番号", "型式名称", "標準金額", "発注金額"] as const;

const OVERSCAN = 10;
const INITIAL_ROWS = 36;

type ScrollAnchor = {
  productId: string | null;
  offset: number;
  top: number;
  left: number;
};

function wheelDelta(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * 320;
  return delta;
}

function captureScrollAnchor(
  wrap: HTMLDivElement,
  anchorRef: { current: ScrollAnchor | null }
) {
  const header = wrap.querySelector("thead");
  const headerBottom =
    header instanceof HTMLElement ? header.getBoundingClientRect().bottom : wrap.getBoundingClientRect().top;
  const rows = wrap.querySelectorAll("tr[data-product-id]");
  let productId: string | null = null;
  let offset = 0;
  for (const row of rows) {
    if (!(row instanceof HTMLElement)) continue;
    const rect = row.getBoundingClientRect();
    if (rect.bottom > headerBottom + 1) {
      productId = row.getAttribute("data-product-id");
      offset = rect.top - headerBottom;
      break;
    }
  }
  anchorRef.current = {
    productId,
    offset,
    top: wrap.scrollTop,
    left: wrap.scrollLeft,
  };
}

function amountText(value: number | null): string {
  if (value === null) return "";
  return formatCurrency(value);
}

function pairKey(productId: string, itemId: string): string {
  return `${productId}:${itemId}`;
}

function amountScopeForDraft(draft: SmartpassDraft | null, items: SmartpassItem[]): number {
  if (!draft) return 0;
  const parsed = parseSmartpassAmountInput(draft.standard);
  if (parsed.kind !== "value") return 0;
  const current = draft.itemId ? items.find((item) => item.id === draft.itemId) : null;
  const parent = current ? current.parent_part_number : draft.parent;
  if (parent === "") return 1;
  const count = items.filter((item) => item.parent_part_number === parent).length;
  return count > 0 ? count : 1;
}

function linkedProductCount(
  draft: SmartpassDraft | null,
  products: Product[],
  items: SmartpassItem[],
  links: SmartpassManualLink[],
  exclusions: SmartpassExclusion[]
): number {
  if (!draft) return 0;
  if (!draft.itemId) return 1;
  const index = buildSmartpassIndex(items);
  const itemsById = new Map(items.map((item) => [item.id, item]));
  let count = 0;
  for (const product of products) {
    if (!isSmartpassPrioritySupplier(product.supplier)) continue;
    const matched = smartpassCandidatesForPart(product.part_number, index);
    const linked = withManualSmartpassLinks(product.id, matched, links, itemsById);
    const visible = hideExcludedCandidates(product.id, linked, exclusions);
    if (visible.some((candidate) => candidate.item.id === draft.itemId)) count += 1;
  }
  return count;
}

function baselineItemsOf(items: SmartpassItem[]): SmartpassBaselineItem[] {
  return items.map((item) => ({
    id: item.id,
    parent: item.parent_part_number,
    model: item.model_number,
    name: item.model_name,
    updatedAt: item.updated_at,
    standard: amountSnapshot(item.standard_amount),
    order: amountSnapshot(item.order_amount),
  }));
}

function amountSnapshot(value: number | null): string {
  return value === null ? "" : value.toFixed(2);
}

function snapshotForItem(
  item: SmartpassBaselineItem,
  items: SmartpassBaselineItem[],
  products: Product[],
  liveItems: SmartpassItem[],
  links: SmartpassManualLink[],
  exclusions: SmartpassExclusion[]
) {
  const siblings = items
    .filter((row) => (item.parent === "" ? row.id === item.id : row.parent === item.parent))
    .map((row) => ({
      id: row.id,
      updatedAt: row.updatedAt,
      standardAmount: row.standard,
      orderAmount: row.order,
    }));
  return {
    expectedUpdatedAt: item.updatedAt,
    expectedExistingItemId: item.id,
    expectedParentPartNumber: item.parent,
    expectedModelNumber: item.model,
    expectedModelName: item.name,
    expectedStandardAmount: item.standard,
    expectedOrderAmount: item.order,
    expectedSiblings: siblings,
    expectedAmountItemCount: siblings.length,
    expectedLinkedCount: linkedProductCount(
      {
        productId: "",
        itemId: item.id,
        parent: item.parent,
        model: item.model,
        name: item.name,
        standard: "",
        focus: "parent",
        expectedUpdatedAt: item.updatedAt,
        expectedExistingItemId: item.id,
        expectedParentPartNumber: item.parent,
        expectedModelNumber: item.model,
        expectedModelName: item.name,
        expectedStandardAmount: item.standard,
        expectedOrderAmount: item.order,
        expectedSiblings: siblings,
        expectedAmountItemCount: siblings.length,
        expectedLinkedCount: 0,
        expectedManualLinkCount: 0,
        baselineItems: items,
        baselineLinks: links,
        baselineExclusions: exclusions,
        conflict: false,
      },
      products,
      liveItems,
      links,
      exclusions
    ),
    expectedManualLinkCount: links.filter((link) => link.smartpass_item_id === item.id).length,
  };
}

function draftSaveError(draft: SmartpassDraft): string | null {
  if (draft.parent === "" && draft.model === "" && draft.name === "") {
    return "親品番、型式番号、型式名称のいずれかを入力してください。";
  }
  if (
    draft.parent !== draft.parent.trim() ||
    draft.model !== draft.model.trim() ||
    draft.name !== draft.name.trim()
  ) {
    return "前後の空白は保存しません。";
  }
  const parsed = parseSmartpassAmountInput(draft.standard);
  if (parsed.kind === "error") {
    return parsed.reason === "scale"
      ? "標準金額の小数第3位以下に数値があるため、丸めずに止めています。"
      : "標準金額を数値として読めません。";
  }
  if (parsed.kind === "value" && orderAmountFromStandard(parsed.value) === null) {
    return "発注金額を標準金額の75%として小数第2位まで正確に計算できないため、丸めずに止めています。";
  }
  return null;
}

const InventoryRow = memo(function InventoryRow({
  product,
  selected,
  onSelect,
  smartpassOpen,
  candidates,
  checked,
  onToggleCandidate,
  canEdit,
  draft,
  onStartEdit,
  onStartCreate,
  onDraftChange,
  onCancelEdit,
  onSaveEdit,
  onRebaseEdit,
  saving,
  editError,
  amountScope,
  linkedCount,
}: {
  product: Product;
  selected: boolean;
  onSelect?: (product: Product) => void;
  smartpassOpen: boolean;
  candidates: SmartpassCandidate[];
  checked: Set<string>;
  onToggleCandidate: (productId: string, itemId: string) => void;
  canEdit: boolean;
  draft: SmartpassDraft | null;
  onStartEdit: (productId: string, item: SmartpassItem, field: SmartpassDraft["focus"]) => void;
  onStartCreate: (productId: string, field: SmartpassDraft["focus"]) => void;
  onDraftChange: (draft: SmartpassDraft) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onRebaseEdit: () => void;
  saving: boolean;
  editError: string | null;
  amountScope: number;
  linkedCount: number;
}) {
  const isLowStock = isBelowReorderPoint(product);
  return (
    <tr
      className={`${selected ? "selected" : ""} ${isLowStock ? "row-low-stock" : ""}`}
      onClick={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("input,button,a,label")) return;
        onSelect?.(product);
      }}
      style={{ cursor: onSelect ? "pointer" : "default" }}
      data-inventory-row="true"
      data-product-id={product.id}
    >
      <td className="inventory-col-shelf">{product.shelf_code}</td>
      <td className="inventory-col-part">{product.part_number}</td>
      <td>{product.supplier}</td>
      <td>{product.department}</td>
      <td>{product.name}</td>
      <td className="smartpass-toggle-cell" aria-hidden="true" />
      {smartpassOpen && (
        <>
          <td className="smartpass-cell">
            <CandidateLines candidates={candidates} field="parent" productId={product.id} checked={checked} onToggle={onToggleCandidate} canEdit={canEdit} draft={draft} onStartEdit={onStartEdit} onStartCreate={onStartCreate} onDraftChange={onDraftChange} onCancelEdit={onCancelEdit} onSaveEdit={onSaveEdit} onRebaseEdit={onRebaseEdit} saving={saving} editError={editError} amountScope={amountScope} linkedCount={linkedCount} />
          </td>
          <td className="smartpass-cell">
            <CandidateLines candidates={candidates} field="model" productId={product.id} checked={checked} onToggle={onToggleCandidate} canEdit={canEdit} draft={draft} onStartEdit={onStartEdit} onStartCreate={onStartCreate} onDraftChange={onDraftChange} onCancelEdit={onCancelEdit} onSaveEdit={onSaveEdit} onRebaseEdit={onRebaseEdit} saving={saving} editError={editError} amountScope={amountScope} linkedCount={linkedCount} />
          </td>
          <td className="smartpass-cell">
            <CandidateLines candidates={candidates} field="name" productId={product.id} checked={checked} onToggle={onToggleCandidate} canEdit={canEdit} draft={draft} onStartEdit={onStartEdit} onStartCreate={onStartCreate} onDraftChange={onDraftChange} onCancelEdit={onCancelEdit} onSaveEdit={onSaveEdit} onRebaseEdit={onRebaseEdit} saving={saving} editError={editError} amountScope={amountScope} linkedCount={linkedCount} />
          </td>
          <td className="smartpass-cell smartpass-amount">
            <CandidateLines candidates={candidates} field="standard" productId={product.id} checked={checked} onToggle={onToggleCandidate} canEdit={canEdit} draft={draft} onStartEdit={onStartEdit} onStartCreate={onStartCreate} onDraftChange={onDraftChange} onCancelEdit={onCancelEdit} onSaveEdit={onSaveEdit} onRebaseEdit={onRebaseEdit} saving={saving} editError={editError} amountScope={amountScope} linkedCount={linkedCount} />
          </td>
          <td className="smartpass-cell smartpass-amount">
            <CandidateLines candidates={candidates} field="order" productId={product.id} checked={checked} onToggle={onToggleCandidate} canEdit={canEdit} draft={draft} onStartEdit={onStartEdit} onStartCreate={onStartCreate} onDraftChange={onDraftChange} onCancelEdit={onCancelEdit} onSaveEdit={onSaveEdit} onRebaseEdit={onRebaseEdit} saving={saving} editError={editError} amountScope={amountScope} linkedCount={linkedCount} />
          </td>
        </>
      )}
      <td className="text-right">{formatNumber(product.quantity)}</td>
      <td className="text-right">{formatCurrency(product.unit_price)}</td>
      <td className="text-right">{formatCurrency(product.stock_amount)}</td>
      <td className="text-right">{formatNumber(product.reorder_point)}</td>
      <td>{product.note}</td>
    </tr>
  );
});

function CandidateLines({
  candidates,
  field,
  productId,
  checked,
  onToggle,
  canEdit,
  draft,
  onStartEdit,
  onStartCreate,
  onDraftChange,
  onCancelEdit,
  onSaveEdit,
  onRebaseEdit,
  saving,
  editError,
  amountScope,
  linkedCount,
}: {
  candidates: SmartpassCandidate[];
  field: "parent" | "model" | "name" | "standard" | "order";
  productId: string;
  checked: Set<string>;
  onToggle: (productId: string, itemId: string) => void;
  canEdit: boolean;
  draft: SmartpassDraft | null;
  onStartEdit: (productId: string, item: SmartpassItem, field: SmartpassDraft["focus"]) => void;
  onStartCreate: (productId: string, field: SmartpassDraft["focus"]) => void;
  onDraftChange: (draft: SmartpassDraft) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onRebaseEdit: () => void;
  saving: boolean;
  editError: string | null;
  amountScope: number;
  linkedCount: number;
}) {
  const editingHere = draft?.productId === productId;
  if (candidates.length === 0 && !(canEdit && editingHere && draft?.itemId === null)) {
    if (!canEdit || field === "order") return null;
    return (
      <button
        type="button"
        className="smartpass-edit-open"
        onClick={() => onStartCreate(productId, field)}
      >
        入力
      </button>
    );
  }
  return (
    <>
      {candidates.map((candidate) => {
        const key = pairKey(productId, candidate.item.id);
        const editing = editingHere && draft?.itemId === candidate.item.id && draft.focus === field;
        return (
          <div
            key={candidate.item.id}
            className={`smartpass-line${editing ? " smartpass-line-editing" : ""}`}
            title={smartpassCandidateTitle(candidate.relation)}
          >
            {field === "parent" && (
              <input
                type="checkbox"
                className="smartpass-check"
                checked={checked.has(key)}
                aria-label={
                  candidate.relation === "estimated"
                    ? `${candidate.item.parent_part_number} の推定候補を選択`
                    : `${candidate.item.parent_part_number} の候補を選択`
                }
                onChange={() => onToggle(productId, candidate.item.id)}
              />
            )}
            {editing && draft ? (
              <SmartpassEditor
                draft={draft}
                field={field}
                onDraftChange={onDraftChange}
                onCancelEdit={onCancelEdit}
                onSaveEdit={onSaveEdit}
                onRebaseEdit={onRebaseEdit}
                saving={saving}
                editError={editError}
                amountScope={amountScope}
                linkedCount={linkedCount}
              />
            ) : canEdit && field !== "order" ? (
              <button
                type="button"
                className="smartpass-edit-open"
                onClick={() => onStartEdit(productId, candidate.item, field)}
              >
                {field === "parent" && (candidate.item.parent_part_number || "入力")}
                {field === "model" && (candidate.item.model_number || "入力")}
                {field === "name" && (candidate.item.model_name || "入力")}
                {field === "standard" && (amountText(candidate.item.standard_amount) || "入力")}
              </button>
            ) : (
              <span>
                {field === "parent" && candidate.item.parent_part_number}
                {field === "model" && candidate.item.model_number}
                {field === "name" && candidate.item.model_name}
                {field === "standard" && amountText(candidate.item.standard_amount)}
                {field === "order" && amountText(candidate.item.order_amount)}
              </span>
            )}
            {field === "parent" && candidate.relation === "estimated" && (
              <span className="smartpass-candidate-mark">候補</span>
            )}
            {field === "parent" && candidate.relation === "manual" && (
              <span className="smartpass-manual-mark">手動</span>
            )}
          </div>
        );
      })}
      {canEdit && field === "parent" && !editingHere && (
        <button type="button" className="smartpass-edit-open" onClick={() => onStartCreate(productId, "parent")}>
          追加
        </button>
      )}
      {editingHere && draft?.itemId === null && draft.focus === field && (
        <div className="smartpass-line smartpass-line-editing">
          <SmartpassEditor
            draft={draft}
            field={field}
            onDraftChange={onDraftChange}
            onCancelEdit={onCancelEdit}
            onSaveEdit={onSaveEdit}
            onRebaseEdit={onRebaseEdit}
            saving={saving}
            editError={editError}
            amountScope={amountScope}
            linkedCount={linkedCount}
          />
        </div>
      )}
      {candidates.length === 0 &&
        editingHere &&
        draft?.itemId === null &&
        draft.focus !== field &&
        canEdit &&
        field !== "order" && (
        <button
          type="button"
          className="smartpass-edit-open"
          onClick={() => onStartCreate(productId, field)}
        >
          入力
        </button>
      )}
    </>
  );
}

function SmartpassEditor({
  draft,
  field,
  onDraftChange,
  onCancelEdit,
  onSaveEdit,
  onRebaseEdit,
  saving,
  editError,
  amountScope,
  linkedCount,
}: {
  draft: SmartpassDraft;
  field: "parent" | "model" | "name" | "standard" | "order";
  onDraftChange: (draft: SmartpassDraft) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onRebaseEdit: () => void;
  saving: boolean;
  editError: string | null;
  amountScope: number;
  linkedCount: number;
}) {
  const parsed = parseSmartpassAmountInput(draft.standard);
  const order =
    parsed.kind === "value" ? orderAmountFromStandard(parsed.value) : null;
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!saving) onSaveEdit();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (!saving) onCancelEdit();
    }
  };
  if (field === "order") {
    return <span>{order === null ? "" : formatCurrency(order)}</span>;
  }
  const value =
    field === "parent"
      ? draft.parent
      : field === "model"
        ? draft.model
        : field === "name"
          ? draft.name
          : draft.standard;
  return (
    <span className="smartpass-editor">
      <input
        className="smartpass-edit-input"
        value={value}
        autoFocus={draft.focus === field}
        disabled={saving}
        aria-label={
          field === "parent"
            ? "親品番"
            : field === "model"
              ? "型式番号"
              : field === "name"
                ? "型式名称"
                : "標準金額"
        }
        onChange={(event) => {
          const next = event.target.value;
          onDraftChange({
            ...draft,
            parent: field === "parent" ? next : draft.parent,
            model: field === "model" ? next : draft.model,
            name: field === "name" ? next : draft.name,
            standard: field === "standard" ? next : draft.standard,
          });
        }}
        onKeyDown={onKey}
      />
      {field === draft.focus && (
        <span className="smartpass-edit-actions">
          <button
            type="button"
            className="smartpass-edit-confirm"
            disabled={saving}
            onClick={onSaveEdit}
          >
            {saving ? "保存中…" : "確定"}
          </button>
          <button
            type="button"
            className="smartpass-edit-cancel"
            disabled={saving}
            onClick={onCancelEdit}
          >
            キャンセル
          </button>
          {draft.conflict && (
            <button type="button" disabled={saving} onClick={onRebaseEdit}>
              最新情報を確認して再編集
            </button>
          )}
          <span className="smartpass-edit-scope">
            {amountScope > 0
              ? `同じ親品番 ${amountScope} 件の金額を更新`
              : "金額は変更しません"}
            {`、表示中の在庫 ${linkedCount} 件`}
          </span>
          {editError && <span className="smartpass-edit-error">{editError}</span>}
        </span>
      )}
    </span>
  );
}

function SortHeader({
  column,
  sort,
  onSort,
}: {
  column: { key: InventorySortKey; label: string };
  sort: InventorySort;
  onSort?: (key: InventorySortKey) => void;
}) {
  const active = sort?.key === column.key;
  const marker = active ? (sort?.direction === "desc" ? " ▼" : " ▲") : "";
  const freezeClass =
    column.key === "shelf_code"
      ? "inventory-col-shelf"
      : column.key === "part_number"
        ? "inventory-col-part"
        : "";
  const className = [onSort ? "inventory-sort-header" : "", freezeClass].filter(Boolean).join(" ");
  return (
    <th
      className={className || undefined}
      aria-sort={active ? (sort?.direction === "desc" ? "descending" : "ascending") : "none"}
      onClick={() => onSort?.(column.key)}
    >
      {column.label}
      {marker}
    </th>
  );
}

function InventoryTableInner({
  products,
  catalogProducts,
  selectedId,
  onSelect,
  sort = null,
  onSort,
  smartpassItems,
  smartpassExclusions,
  smartpassManualLinks,
  smartpassNotice,
  smartpassBusy = false,
  smartpassAdmin = false,
  onExclude,
  onRestore,
  onSaveSmartpass,
}: InventoryTableProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const rowHeightRef = useRef(28);
  const anchorRef = useRef<ScrollAnchor | null>(null);
  const restoreScrollRef = useRef(false);
  const restorePassesRef = useRef(0);
  const updateRangeRef = useRef<() => void>(() => {});
  const [range, setRange] = useState({ start: 0, end: INITIAL_ROWS });
  const [smartpassOpen, setSmartpassOpen] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [restoreChecked, setRestoreChecked] = useState<Set<string>>(() => new Set());
  const [showExcluded, setShowExcluded] = useState(false);
  const [restoreTick, setRestoreTick] = useState(0);
  const [draft, setDraft] = useState<SmartpassDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const index = useMemo(() => buildSmartpassIndex(smartpassItems), [smartpassItems]);
  const candidatesByProduct = useMemo(() => {
    const map = new Map<string, SmartpassCandidate[]>();
    for (const product of products) {
      if (!isSmartpassPrioritySupplier(product.supplier)) {
        map.set(product.id, []);
        continue;
      }
      const matched = smartpassCandidatesForPart(product.part_number, index);
      const itemsById = new Map(smartpassItems.map((item) => [item.id, item]));
      const linked = withManualSmartpassLinks(
        product.id,
        matched,
        smartpassManualLinks,
        itemsById
      );
      map.set(product.id, hideExcludedCandidates(product.id, linked, smartpassExclusions));
    }
    return map;
  }, [products, index, smartpassExclusions, smartpassManualLinks, smartpassItems]);

  const amountScope = useMemo(
    () => amountScopeForDraft(draft, smartpassItems),
    [draft, smartpassItems]
  );
  const linkedCount = useMemo(
    () =>
      linkedProductCount(
        draft,
        catalogProducts,
        smartpassItems,
        smartpassManualLinks,
        smartpassExclusions
      ),
    [draft, catalogProducts, smartpassItems, smartpassManualLinks, smartpassExclusions]
  );

  const excludedRows = useMemo(() => {
    const itemsById = new Map(smartpassItems.map((item) => [item.id, item]));
    const productsById = new Map(catalogProducts.map((product) => [product.id, product]));
    return smartpassExclusions
      .map((exclusion) => ({
        exclusion,
        item: itemsById.get(exclusion.smartpass_item_id) ?? null,
        product: productsById.get(exclusion.product_id) ?? null,
      }))
      .filter((row) => row.item);
  }, [smartpassExclusions, smartpassItems, catalogProducts]);

  useEffect(() => {
    setChecked(new Set());
    setRestoreChecked(new Set());
  }, [smartpassExclusions]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const measureShelf = () => {
      const shelf = wrap.querySelector("th.inventory-col-shelf");
      if (shelf instanceof HTMLElement && shelf.offsetWidth > 0) {
        wrap.style.setProperty(
          "--inventory-shelf-width",
          `${Math.ceil(shelf.getBoundingClientRect().width)}px`
        );
      }
    };

    const update = () => {
      measureShelf();
      if (!restoreScrollRef.current) captureScrollAnchor(wrap, anchorRef);
      if (smartpassOpen) return;
      const sample = wrap.querySelector("tr[data-inventory-row='true']");
      if (sample instanceof HTMLElement && sample.offsetHeight > 0) {
        rowHeightRef.current = sample.offsetHeight;
      }
      const rowHeight = rowHeightRef.current || 28;
      const wrapScrolls = wrap.scrollHeight > wrap.clientHeight + 1;
      const scrolledPast = wrapScrolls
        ? wrap.scrollTop
        : Math.max(0, -wrap.getBoundingClientRect().top);
      const viewportHeight = wrapScrolls
        ? wrap.clientHeight || window.innerHeight || 800
        : window.innerHeight || 800;
      const start = Math.max(0, Math.floor(scrolledPast / rowHeight) - OVERSCAN);
      const visibleCount = Math.ceil(viewportHeight / rowHeight) + OVERSCAN * 2;
      const end = Math.min(products.length, start + visibleCount);
      setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    updateRangeRef.current = update;

    update();
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.shiftKey) return;
      const delta = wheelDelta(event.deltaY !== 0 ? event.deltaY : event.deltaX, event.deltaMode);
      if (delta === 0) return;
      event.preventDefault();
      wrap.scrollLeft += delta;
    };
    window.addEventListener("scroll", onScroll, { passive: true } as AddEventListenerOptions);
    window.addEventListener("resize", onScroll);
    wrap.addEventListener("scroll", onScroll, { passive: true } as AddEventListenerOptions);
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      wrap.removeEventListener("scroll", onScroll);
      wrap.removeEventListener("wheel", onWheel);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [products, smartpassOpen, products.length]);

  const exclusionsSeenRef = useRef(smartpassExclusions);
  useLayoutEffect(() => {
    if (exclusionsSeenRef.current !== smartpassExclusions) {
      exclusionsSeenRef.current = smartpassExclusions;
      restoreScrollRef.current = true;
    }
  }, [smartpassExclusions]);

  const itemsSeenRef = useRef(smartpassItems);
  useLayoutEffect(() => {
    if (itemsSeenRef.current !== smartpassItems) {
      itemsSeenRef.current = smartpassItems;
      restoreScrollRef.current = true;
    }
  }, [smartpassItems]);

  const saveDraft = async () => {
    if (!draft || savingEdit || smartpassBusy) return;
    const invalid = draftSaveError(draft);
    if (invalid) {
      setEditError(invalid);
      return;
    }
    const parsed = parseSmartpassAmountInput(draft.standard);
    const existing =
      draft.itemId === null
        ? draft.baselineItems.find(
            (item) =>
              item.parent === draft.parent &&
              item.model === draft.model &&
              item.name === draft.name
          ) ?? null
        : null;
    const createSnapshot = existing
      ? snapshotForItem(
          existing,
          draft.baselineItems,
          catalogProducts,
          draft.baselineItems.map((item) => ({
            id: item.id,
            parent_part_number: item.parent,
            model_number: item.model,
            model_name: item.name,
            updated_at: item.updatedAt,
            standard_amount: item.standard === "" ? null : Number(item.standard),
            order_amount: item.order === "" ? null : Number(item.order),
          })),
          draft.baselineLinks,
          draft.baselineExclusions
        )
      : null;
    setSavingEdit(true);
    setEditError(null);
    try {
      await onSaveSmartpass({
        productId: draft.productId,
        itemId: draft.itemId,
        parentPartNumber: draft.parent,
        modelNumber: draft.model,
        modelName: draft.name,
        standardAmount: parsed.kind === "value" ? parsed.value.toFixed(2) : "",
        expectedUpdatedAt: draft.itemId
          ? draft.expectedUpdatedAt
          : createSnapshot?.expectedUpdatedAt ?? null,
        expectedExistingItemId: draft.itemId ? null : createSnapshot?.expectedExistingItemId ?? null,
        expectedParentPartNumber: draft.itemId
          ? draft.expectedParentPartNumber
          : createSnapshot?.expectedParentPartNumber ?? "",
        expectedModelNumber: draft.itemId
          ? draft.expectedModelNumber
          : createSnapshot?.expectedModelNumber ?? "",
        expectedModelName: draft.itemId
          ? draft.expectedModelName
          : createSnapshot?.expectedModelName ?? "",
        expectedStandardAmount: draft.itemId
          ? draft.expectedStandardAmount
          : createSnapshot?.expectedStandardAmount ?? "",
        expectedOrderAmount: draft.itemId
          ? draft.expectedOrderAmount
          : createSnapshot?.expectedOrderAmount ?? "",
        expectedSiblings: draft.itemId
          ? draft.expectedSiblings
          : createSnapshot?.expectedSiblings ?? [],
        expectedAmountItemCount: draft.itemId
          ? draft.expectedAmountItemCount
          : createSnapshot?.expectedAmountItemCount ?? 0,
        expectedLinkedCount: draft.itemId
          ? draft.expectedLinkedCount
          : createSnapshot?.expectedLinkedCount ?? 0,
        expectedManualLinkCount: draft.itemId
          ? draft.expectedManualLinkCount
          : createSnapshot?.expectedManualLinkCount ?? 0,
      });
      setDraft(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "保存に失敗しました。";
      setEditError(message);
      if (message === SMARTPASS_MANUAL_CONFLICT) {
        setDraft((current) => (current ? { ...current, conflict: true } : current));
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const rebaseDraft = () => {
    if (!draft || savingEdit) return;
    const baseline = baselineItemsOf(smartpassItems);
    if (draft.itemId) {
      const current = baseline.find((item) => item.id === draft.itemId);
      if (!current) {
        setEditError(SMARTPASS_MANUAL_CONFLICT);
        return;
      }
      setDraft({
        ...draft,
        ...snapshotForItem(
          current,
          baseline,
          catalogProducts,
          smartpassItems,
          smartpassManualLinks,
          smartpassExclusions
        ),
        baselineItems: baseline,
        baselineLinks: smartpassManualLinks,
        baselineExclusions: smartpassExclusions,
        conflict: false,
      });
    } else {
      setDraft({
        ...draft,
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
        baselineItems: baseline,
        baselineLinks: smartpassManualLinks,
        baselineExclusions: smartpassExclusions,
        conflict: false,
      });
    }
    setEditError("最新情報を確認しました。内容を確認してから保存してください。");
  };

  useLayoutEffect(() => {
    if (!restoreScrollRef.current) return;
    const wrap = wrapRef.current;
    const anchor = anchorRef.current;
    if (!wrap || !anchor) {
      restoreScrollRef.current = false;
      restorePassesRef.current = 0;
      return;
    }
    wrap.scrollLeft = anchor.left;
    const row = anchor.productId
      ? wrap.querySelector(`tr[data-product-id="${anchor.productId}"]`)
      : null;
    if (!(row instanceof HTMLElement) && anchor.productId && restorePassesRef.current < 2) {
      const index = products.findIndex((product) => product.id === anchor.productId);
      if (index >= 0) {
        restorePassesRef.current += 1;
        wrap.scrollTop = Math.max(0, index * (rowHeightRef.current || 28));
        updateRangeRef.current();
        setRestoreTick((tick) => tick + 1);
        return;
      }
    }
    restoreScrollRef.current = false;
    restorePassesRef.current = 0;
    if (row instanceof HTMLElement) {
      const header = wrap.querySelector("thead");
      const headerBottom =
        header instanceof HTMLElement ? header.getBoundingClientRect().bottom : wrap.getBoundingClientRect().top;
      wrap.scrollTop += row.getBoundingClientRect().top - headerBottom - anchor.offset;
    } else {
      wrap.scrollTop = anchor.top;
    }
    updateRangeRef.current();
  }, [smartpassOpen, smartpassExclusions, showExcluded, products, range.start, range.end, restoreTick]);

  const toggleCandidate = (productId: string, itemId: string) => {
    const key = pairKey(productId, itemId);
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedPairs = (): SmartpassPair[] =>
    [...checked].map((key) => {
      const splitAt = key.indexOf(":");
      return {
        product_id: key.slice(0, splitAt),
        smartpass_item_id: key.slice(splitAt + 1),
      };
    });

  const selectedRestorePairs = (): SmartpassPair[] =>
    [...restoreChecked].map((key) => {
      const splitAt = key.indexOf(":");
      return {
        product_id: key.slice(0, splitAt),
        smartpass_item_id: key.slice(splitAt + 1),
      };
    });

  if (products.length === 0) {
    return (
      <div className="access-panel p-4 text-center text-sm">
        該当するデータがありません
      </div>
    );
  }

  const columnCount = smartpassOpen ? 16 : 11;
  const start = smartpassOpen ? 0 : Math.min(range.start, Math.max(0, products.length - 1));
  const end = smartpassOpen
    ? products.length
    : Math.min(products.length, Math.max(range.end, start + 1));
  const rowHeight = rowHeightRef.current || 28;
  const topPad = smartpassOpen ? 0 : start * rowHeight;
  const bottomPad = smartpassOpen ? 0 : Math.max(0, products.length - end) * rowHeight;
  const visible = products.slice(start, end);

  return (
    <>
      {smartpassOpen && (
        <div className="smartpass-toolbar">
          {smartpassNotice && <p className="smartpass-notice">{smartpassNotice}</p>}
          <p className="smartpass-legend">
            オレンジの「候補」は、ハイフンの有無だけが違う行です。正しい部品としては確定していません。
          </p>
          <AccessButton
            variant="orange"
            disabled={smartpassBusy || checked.size === 0}
            onClick={() => onExclude(selectedPairs())}
          >
            選択した候補を除外
          </AccessButton>
            <AccessButton
              variant="blue"
              onClick={() => {
                const wrap = wrapRef.current;
                if (wrap) captureScrollAnchor(wrap, anchorRef);
                restoreScrollRef.current = true;
                setShowExcluded((open) => !open);
              }}
            >
            除外済みを確認（{excludedRows.length}）
          </AccessButton>
        </div>
      )}
      {smartpassOpen && showExcluded && (
        <div className="access-panel smartpass-excluded">
          <div className="smartpass-toolbar">
            <strong>除外済みの候補</strong>
            <AccessButton
              variant="blue"
              disabled={smartpassBusy || restoreChecked.size === 0}
              onClick={() => onRestore(selectedRestorePairs())}
            >
              選択した候補を復元
            </AccessButton>
            <AccessButton
              variant="blue"
              onClick={() => {
                const wrap = wrapRef.current;
                if (wrap) captureScrollAnchor(wrap, anchorRef);
                restoreScrollRef.current = true;
                setShowExcluded(false);
              }}
            >
              閉じる
            </AccessButton>
          </div>
          {excludedRows.length === 0 ? (
            <p className="smartpass-excluded-empty">除外済みの候補はありません。</p>
          ) : (
            <div className="smartpass-excluded-scroll">
              <table className="access-table smartpass-excluded-table">
                <thead>
                  <tr>
                    <th>選択</th>
                    <th>品番</th>
                    <th>品名</th>
                    <th>仕入先</th>
                    <th className="smartpass-head">親品番</th>
                    <th className="smartpass-head">型式番号</th>
                    <th className="smartpass-head">型式名称</th>
                  </tr>
                </thead>
                <tbody>
                  {excludedRows.map((row) => {
                    const key = pairKey(row.exclusion.product_id, row.exclusion.smartpass_item_id);
                    return (
                      <tr key={key}>
                        <td>
                          <input
                            type="checkbox"
                            className="smartpass-check"
                            checked={restoreChecked.has(key)}
                            aria-label={`${row.product?.part_number ?? ""} の除外を選択`}
                            onChange={() => {
                              setRestoreChecked((current) => {
                                const next = new Set(current);
                                if (next.has(key)) next.delete(key);
                                else next.add(key);
                                return next;
                              });
                            }}
                          />
                        </td>
                        <td>{row.product?.part_number ?? ""}</td>
                        <td>{row.product?.name ?? ""}</td>
                        <td>{row.product?.supplier ?? ""}</td>
                        <td className="smartpass-cell">
                          {row.item?.parent_part_number}
                          {row.product &&
                            row.item &&
                            classifySmartpassItem(row.product.part_number, row.item) === "estimated" && (
                              <span className="smartpass-candidate-mark">候補</span>
                            )}
                        </td>
                        <td className="smartpass-cell">{row.item?.model_number}</td>
                        <td className="smartpass-cell">{row.item?.model_name}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <div ref={wrapRef} className="table-scroll-wrapper inventory-table-scroll access-panel flex-1">
        <table className={`access-table inventory-table${smartpassOpen ? " smartpass-open" : ""}`}>
          <thead>
            <tr>
              {LEAD_COLUMNS.map((column) => (
                <SortHeader key={column.key} column={column} sort={sort} onSort={onSort} />
              ))}
              <th className="smartpass-toggle-col">
                <button
                  type="button"
                  className="smartpass-toggle-button"
                  aria-expanded={smartpassOpen}
                  onClick={() => {
                    const wrap = wrapRef.current;
                    if (wrap) captureScrollAnchor(wrap, anchorRef);
                    restoreScrollRef.current = true;
                    setSmartpassOpen((open) => !open);
                  }}
                >
                  {smartpassOpen ? "SmartPass ▼" : "SmartPass ▶"}
                </button>
              </th>
              {smartpassOpen &&
                SMARTPASS_HEADERS.map((label) => (
                  <th key={label} className="smartpass-head">
                    {label}
                  </th>
                ))}
              {TAIL_COLUMNS.map((column) => (
                <SortHeader key={column.key} column={column} sort={sort} onSort={onSort} />
              ))}
            </tr>
          </thead>
          <tbody>
            {topPad > 0 && (
              <tr className="inventory-virtual-spacer" aria-hidden="true">
                <td colSpan={columnCount} style={{ height: topPad }} />
              </tr>
            )}
            {visible.map((product) => (
              <InventoryRow
                key={product.id}
                product={product}
                selected={selectedId === product.id}
                onSelect={onSelect}
                smartpassOpen={smartpassOpen}
                candidates={candidatesByProduct.get(product.id) ?? []}
                checked={checked}
              onToggleCandidate={toggleCandidate}
              canEdit={smartpassAdmin}
              draft={draft}
              onStartEdit={(productId, item, field) => {
                setEditError(null);
                const baseline = baselineItemsOf(smartpassItems);
                const current = baseline.find((row) => row.id === item.id);
                if (!current || current.updatedAt === "") {
                  setEditError("編集開始時点の更新情報がありません。");
                  return;
                }
                setDraft({
                  productId,
                  itemId: item.id,
                  parent: item.parent_part_number,
                  model: item.model_number,
                  name: item.model_name,
                  standard: item.standard_amount === null ? "" : String(item.standard_amount),
                  focus: field,
                  ...snapshotForItem(
                    current,
                    baseline,
                    catalogProducts,
                    smartpassItems,
                    smartpassManualLinks,
                    smartpassExclusions
                  ),
                  baselineItems: baseline,
                  baselineLinks: smartpassManualLinks,
                  baselineExclusions: smartpassExclusions,
                  conflict: false,
                });
              }}
              onStartCreate={(productId, field) => {
                setEditError(null);
                setDraft((current) => {
                  if (current && current.productId === productId && current.itemId === null) {
                    return { ...current, focus: field };
                  }
                  return {
                    productId,
                    itemId: null,
                    parent: "",
                    model: "",
                    name: "",
                    standard: "",
                    focus: field,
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
                    baselineItems: baselineItemsOf(smartpassItems),
                    baselineLinks: smartpassManualLinks,
                    baselineExclusions: smartpassExclusions,
                    conflict: false,
                  };
                });
              }}
              onDraftChange={setDraft}
              onCancelEdit={() => {
                if (savingEdit) return;
                setDraft(null);
                setEditError(null);
              }}
              onSaveEdit={() => {
                void saveDraft();
              }}
              onRebaseEdit={rebaseDraft}
              saving={savingEdit || smartpassBusy}
              editError={editError}
              amountScope={amountScope}
              linkedCount={linkedCount}
            />
            ))}
            {bottomPad > 0 && (
              <tr className="inventory-virtual-spacer" aria-hidden="true">
                <td colSpan={columnCount} style={{ height: bottomPad }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

export const InventoryTable = memo(InventoryTableInner);
