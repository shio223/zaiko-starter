/**
 * 在庫リストの印刷プレビュー。
 * 仮想スクロール中の表示行ではなく、対象の全行を出力する。
 */
"use client";

import { useEffect, useMemo, useState } from "react";
import type { Product } from "@/lib/types/product";
import { AccessButton } from "@/components/ui/AccessButton";
import { formatCurrency, formatNumber } from "@/lib/utils/product";

type InventoryPrintPreviewProps = {
  open: boolean;
  allProducts: Product[];
  filteredProducts: Product[];
  onClose: () => void;
};

function formatPrintDateTime(value: Date): string {
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(value);
}

export function InventoryPrintPreview({
  open,
  allProducts,
  filteredProducts,
  onClose,
}: InventoryPrintPreviewProps) {
  const [scope, setScope] = useState<"filtered" | "all">("filtered");
  const [printedAt, setPrintedAt] = useState(() => new Date());

  useEffect(() => {
    if (!open) return;
    setScope("filtered");
    setPrintedAt(new Date());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    document.body.classList.add("inventory-print-active");
    const style = document.createElement("style");
    style.setAttribute("data-inventory-print-page", "true");
    style.textContent =
      "@media print { @page { size: A4 landscape; margin: 8mm; } }";
    document.head.appendChild(style);
    return () => {
      document.body.classList.remove("inventory-print-active");
      style.remove();
    };
  }, [open]);

  const rows = scope === "all" ? allProducts : filteredProducts;
  const totalAmount = useMemo(
    () => rows.reduce((sum, product) => sum + (product.stock_amount ?? 0), 0),
    [rows]
  );

  if (!open) return null;

  return (
    <div className="inventory-print-overlay" role="dialog" aria-modal="true" aria-labelledby="inventory-print-title">
      <div className="inventory-print-toolbar">
        <p id="inventory-print-title" className="inventory-print-title">
          印刷プレビュー
        </p>
        <label className="inventory-print-scope">
          <input
            type="radio"
            name="inventory-print-scope"
            checked={scope === "filtered"}
            onChange={() => setScope("filtered")}
          />
          検索・絞り込み結果
        </label>
        <label className="inventory-print-scope">
          <input
            type="radio"
            name="inventory-print-scope"
            checked={scope === "all"}
            onChange={() => setScope("all")}
          />
          全件
        </label>
        <AccessButton
          variant="green"
          onClick={() => {
            setPrintedAt(new Date());
            window.setTimeout(() => window.print(), 0);
          }}
          disabled={rows.length === 0}
        >
          印刷する
        </AccessButton>
        <AccessButton variant="orange" onClick={onClose}>
          閉じる
        </AccessButton>
      </div>

      <div className="inventory-print-sheet">
        <div className="inventory-print-meta">
          <h2>在庫リスト</h2>
          <p>印刷日時: {formatPrintDateTime(printedAt)}</p>
          <p>
            件数: {formatNumber(rows.length)} 件
            {scope === "all" ? "（全件）" : "（検索・絞り込み結果）"}
          </p>
          <p>在庫金額合計: {formatCurrency(totalAmount)}</p>
        </div>

        {rows.length === 0 ? (
          <p>印刷できるデータがありません。</p>
        ) : (
          <table className="inventory-print-table">
            <thead>
              <tr>
                <th>棚番</th>
                <th>品番</th>
                <th>仕入先</th>
                <th>部門</th>
                <th>品名</th>
                <th>数量</th>
                <th>単価</th>
                <th>在庫金額</th>
                <th>発注点</th>
                <th>備考</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((product) => (
                <tr key={product.id}>
                  <td>{product.shelf_code}</td>
                  <td>{product.part_number}</td>
                  <td>{product.supplier}</td>
                  <td>{product.department}</td>
                  <td>{product.name}</td>
                  <td className="inventory-print-num">{formatNumber(product.quantity)}</td>
                  <td className="inventory-print-num">{formatCurrency(product.unit_price)}</td>
                  <td className="inventory-print-num">{formatCurrency(product.stock_amount)}</td>
                  <td className="inventory-print-num">{formatNumber(product.reorder_point)}</td>
                  <td className="inventory-print-note">{product.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <p className="inventory-print-total">
          在庫金額合計: {formatCurrency(totalAmount)}
        </p>
      </div>
    </div>
  );
}
