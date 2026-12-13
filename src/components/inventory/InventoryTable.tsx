/**
 * 在庫リストの一覧表
 * 黄色ヘッダー・横スクロール対応（iPad向け）
 * 初期表示の負荷を抑えるため、画面内の行だけを描画する
 */
"use client";

import { memo, useLayoutEffect, useRef, useState } from "react";
import type { Product } from "@/lib/types/product";
import { isBelowReorderPoint } from "@/lib/types/product";
import {
  formatCurrency,
  formatNumber,
  type InventorySort,
  type InventorySortKey,
} from "@/lib/utils/product";

type InventoryTableProps = {
  products: Product[];
  selectedId?: string | null;
  onSelect?: (product: Product) => void;
  sort?: InventorySort;
  onSort?: (key: InventorySortKey) => void;
};

const SORT_COLUMNS: Array<{ key: InventorySortKey; label: string }> = [
  { key: "shelf_code", label: "棚番" },
  { key: "part_number", label: "品番" },
  { key: "supplier", label: "仕入先" },
  { key: "department", label: "部門" },
  { key: "name", label: "品名" },
  { key: "quantity", label: "数量" },
  { key: "unit_price", label: "単価" },
  { key: "stock_amount", label: "在庫金額" },
  { key: "reorder_point", label: "発注点" },
  { key: "note", label: "備考" },
];

const OVERSCAN = 10;
const INITIAL_ROWS = 36;

const InventoryRow = memo(function InventoryRow({
  product,
  selected,
  onSelect,
}: {
  product: Product;
  selected: boolean;
  onSelect?: (product: Product) => void;
}) {
  const isLowStock = isBelowReorderPoint(product);
  return (
    <tr
      className={`${selected ? "selected" : ""} ${isLowStock ? "row-low-stock" : ""}`}
      onClick={() => onSelect?.(product)}
      style={{ cursor: onSelect ? "pointer" : "default" }}
      data-inventory-row="true"
    >
      <td>{product.shelf_code}</td>
      <td>{product.part_number}</td>
      <td>{product.supplier}</td>
      <td>{product.department}</td>
      <td>{product.name}</td>
      <td className="text-right">{formatNumber(product.quantity)}</td>
      <td className="text-right">{formatCurrency(product.unit_price)}</td>
      <td className="text-right">{formatCurrency(product.stock_amount)}</td>
      <td className="text-right">{formatNumber(product.reorder_point)}</td>
      <td>{product.note}</td>
    </tr>
  );
});

function InventoryTableInner({
  products,
  selectedId,
  onSelect,
  sort = null,
  onSort,
}: InventoryTableProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const rowHeightRef = useRef(28);
  const [range, setRange] = useState({ start: 0, end: INITIAL_ROWS });

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const update = () => {
      const sample = wrap.querySelector("tr[data-inventory-row='true']");
      if (sample instanceof HTMLElement && sample.offsetHeight > 0) {
        rowHeightRef.current = sample.offsetHeight;
      }
      const rowHeight = rowHeightRef.current || 28;
      const wrapScrolls = wrap.scrollHeight > wrap.clientHeight + 1;
      // iPad以上は一覧ラッパー内スクロール、スマホはページ全体スクロール
      const scrolledPast = wrapScrolls
        ? wrap.scrollTop
        : Math.max(0, -wrap.getBoundingClientRect().top);
      const viewportHeight = wrapScrolls
        ? wrap.clientHeight || window.innerHeight || 800
        : window.innerHeight || 800;
      const start = Math.max(0, Math.floor(scrolledPast / rowHeight) - OVERSCAN);
      const visibleCount = Math.ceil(viewportHeight / rowHeight) + OVERSCAN * 2;
      const end = Math.min(products.length, start + visibleCount);
      setRange((prev) =>
        prev.start === start && prev.end === end ? prev : { start, end }
      );
    };

    update();
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true } as AddEventListenerOptions);
    window.addEventListener("resize", onScroll);
    wrap.addEventListener("scroll", onScroll, { passive: true } as AddEventListenerOptions);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      wrap.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [products]);

  if (products.length === 0) {
    return (
      <div className="access-panel p-4 text-center text-sm">
        該当するデータがありません
      </div>
    );
  }

  const start = Math.min(range.start, Math.max(0, products.length - 1));
  const end = Math.min(products.length, Math.max(range.end, start + 1));
  const rowHeight = rowHeightRef.current || 28;
  const topPad = start * rowHeight;
  const bottomPad = Math.max(0, products.length - end) * rowHeight;
  const visible = products.slice(start, end);

  return (
    <div ref={wrapRef} className="table-scroll-wrapper access-panel flex-1">
      <table className="access-table inventory-table">
        <thead>
          <tr>
            {SORT_COLUMNS.map((column) => {
              const active = sort?.key === column.key;
              const marker = active ? (sort?.direction === "desc" ? " ▼" : " ▲") : "";
              return (
                <th
                  key={column.key}
                  className={onSort ? "inventory-sort-header" : undefined}
                  aria-sort={
                    active
                      ? sort?.direction === "desc"
                        ? "descending"
                        : "ascending"
                      : "none"
                  }
                  onClick={() => onSort?.(column.key)}
                >
                  {column.label}
                  {marker}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {topPad > 0 && (
            <tr className="inventory-virtual-spacer" aria-hidden="true">
              <td colSpan={10} style={{ height: topPad }} />
            </tr>
          )}
          {visible.map((product) => (
            <InventoryRow
              key={product.id}
              product={product}
              selected={selectedId === product.id}
              onSelect={onSelect}
            />
          ))}
          {bottomPad > 0 && (
            <tr className="inventory-virtual-spacer" aria-hidden="true">
              <td colSpan={10} style={{ height: bottomPad }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export const InventoryTable = memo(InventoryTableInner);
