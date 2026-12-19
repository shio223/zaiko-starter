/**
 * 在庫リストの一覧表
 * 黄色ヘッダー・横スクロール対応（iPad向け）
 * SmartPassを閉じているときは画面内の行だけを描画する。
 * 開いているときは候補の行の高さが揃わないため、全行を描画する。
 */
"use client";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  type SmartpassCandidate,
  type SmartpassExclusion,
  type SmartpassItem,
} from "@/lib/smartpass/catalog";

type InventoryTableProps = {
  products: Product[];
  catalogProducts: Product[];
  selectedId?: string | null;
  onSelect?: (product: Product) => void;
  sort?: InventorySort;
  onSort?: (key: InventorySortKey) => void;
  smartpassItems: SmartpassItem[];
  smartpassExclusions: SmartpassExclusion[];
  smartpassNotice: string | null;
  smartpassBusy?: boolean;
  onExclude: (pairs: SmartpassPair[]) => void;
  onRestore: (pairs: SmartpassPair[]) => void;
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

const InventoryRow = memo(function InventoryRow({
  product,
  selected,
  onSelect,
  smartpassOpen,
  candidates,
  checked,
  onToggleCandidate,
}: {
  product: Product;
  selected: boolean;
  onSelect?: (product: Product) => void;
  smartpassOpen: boolean;
  candidates: SmartpassCandidate[];
  checked: Set<string>;
  onToggleCandidate: (productId: string, itemId: string) => void;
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
            <CandidateLines candidates={candidates} field="parent" productId={product.id} checked={checked} onToggle={onToggleCandidate} />
          </td>
          <td className="smartpass-cell">
            <CandidateLines candidates={candidates} field="model" productId={product.id} checked={checked} onToggle={onToggleCandidate} />
          </td>
          <td className="smartpass-cell">
            <CandidateLines candidates={candidates} field="name" productId={product.id} checked={checked} onToggle={onToggleCandidate} />
          </td>
          <td className="smartpass-cell smartpass-amount">
            <CandidateLines candidates={candidates} field="standard" productId={product.id} checked={checked} onToggle={onToggleCandidate} />
          </td>
          <td className="smartpass-cell smartpass-amount">
            <CandidateLines candidates={candidates} field="order" productId={product.id} checked={checked} onToggle={onToggleCandidate} />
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
}: {
  candidates: SmartpassCandidate[];
  field: "parent" | "model" | "name" | "standard" | "order";
  productId: string;
  checked: Set<string>;
  onToggle: (productId: string, itemId: string) => void;
}) {
  if (candidates.length === 0) return null;
  return (
    <>
      {candidates.map((candidate) => {
        const key = pairKey(productId, candidate.item.id);
        return (
          <div key={candidate.item.id} className="smartpass-line" title={smartpassCandidateTitle(candidate.relation)}>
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
            <span>
              {field === "parent" && candidate.item.parent_part_number}
              {field === "model" && candidate.item.model_number}
              {field === "name" && candidate.item.model_name}
              {field === "standard" && amountText(candidate.item.standard_amount)}
              {field === "order" && amountText(candidate.item.order_amount)}
            </span>
            {field === "parent" && candidate.relation === "estimated" && (
              <span className="smartpass-candidate-mark">候補</span>
            )}
          </div>
        );
      })}
    </>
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
  smartpassNotice,
  smartpassBusy = false,
  onExclude,
  onRestore,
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

  const index = useMemo(() => buildSmartpassIndex(smartpassItems), [smartpassItems]);
  const candidatesByProduct = useMemo(() => {
    const map = new Map<string, SmartpassCandidate[]>();
    for (const product of products) {
      if (!isSmartpassPrioritySupplier(product.supplier)) {
        map.set(product.id, []);
        continue;
      }
      const matched = smartpassCandidatesForPart(product.part_number, index);
      map.set(product.id, hideExcludedCandidates(product.id, matched, smartpassExclusions));
    }
    return map;
  }, [products, index, smartpassExclusions]);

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
