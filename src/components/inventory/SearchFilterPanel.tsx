/**
 * 検索・絞り込みパネル（在庫リスト・マスタ一覧の左側）
 * shelfOptions 指定時のみ棚番を先頭の選択リストにする（バーコード印刷用）
 */
"use client";

import type { SearchFilter } from "@/lib/types/product";
import { AccessPanel } from "@/components/ui/AccessPanel";
import { AccessInput } from "@/components/ui/AccessInput";
import { AccessButton } from "@/components/ui/AccessButton";

type SearchFilterPanelProps = {
  filter: SearchFilter;
  onChange: (filter: SearchFilter) => void;
  onClear: () => void;
  /** 指定時: 棚番を DISTINCT 選択リストで先頭表示（文字列のまま） */
  shelfOptions?: string[];
  onShelfSelect?: (shelfCode: string) => void;
  /** 在庫リスト: 棚番を先頭にし、選択と手入力の両方を使う */
  shelfSearch?: "inventory";
};

export function SearchFilterPanel({
  filter,
  onChange,
  onClear,
  shelfOptions,
  onShelfSelect,
  shelfSearch,
}: SearchFilterPanelProps) {
  const update = (key: keyof SearchFilter, value: string) => {
    onChange({ ...filter, [key]: value });
  };

  const useShelfSelect = Array.isArray(shelfOptions);
  const inventoryShelf = shelfSearch === "inventory";

  return (
    <AccessPanel title="検索・絞り込み" className="search-filter-panel">
      {inventoryShelf && (
        <div className="mb-3">
          <label htmlFor="search-shelf-select" className="access-label">
            棚番
          </label>
          <select
            id="search-shelf-select"
            className="access-input inventory-shelf-select w-full mb-2"
            value={filter.shelfExact ? filter.shelfNumber : ""}
            onChange={(e) => {
              const value = e.target.value;
              onChange({
                ...filter,
                shelfNumber: value,
                shelfExact: value !== "",
              });
              onShelfSelect?.(value);
            }}
          >
            <option value="">すべて</option>
            {(shelfOptions ?? []).map((shelf) => (
              <option key={shelf} value={shelf}>
                {shelf}
              </option>
            ))}
          </select>
          <AccessInput
            id="search-shelf-number"
            label="棚番（手入力）"
            value={filter.shelfExact ? "" : filter.shelfNumber}
            onChange={(e) =>
              onChange({
                ...filter,
                shelfNumber: e.target.value,
                shelfExact: false,
              })
            }
            placeholder="棚番で検索"
          />
        </div>
      )}

      {useShelfSelect && !inventoryShelf && (
        <div className="mb-3">
          <label htmlFor="search-shelf-select" className="access-label">
            棚番（選択）
          </label>
          <select
            id="search-shelf-select"
            className="access-input w-full"
            value={filter.shelfNumber}
            onChange={(e) => {
              const value = e.target.value;
              onChange({ ...filter, shelfNumber: value });
              onShelfSelect?.(value);
            }}
          >
            <option value="">（棚番を選択）</option>
            {shelfOptions.map((shelf) => (
              <option key={shelf} value={shelf}>
                {shelf}
              </option>
            ))}
          </select>
        </div>
      )}

      <AccessInput
        id="search-part-number"
        label="品番"
        value={filter.partNumber}
        onChange={(e) => update("partNumber", e.target.value)}
        placeholder="品番で検索"
      />
      <AccessInput
        id="search-product-name"
        label="品名"
        value={filter.productName}
        onChange={(e) => update("productName", e.target.value)}
        placeholder="品名で検索"
      />
      {!useShelfSelect && !inventoryShelf && (
        <AccessInput
          id="search-shelf-number"
          label="棚番"
          value={filter.shelfNumber}
          onChange={(e) => update("shelfNumber", e.target.value)}
          placeholder="棚番で検索"
        />
      )}
      <AccessInput
        id="search-supplier"
        label="仕入先"
        value={filter.supplier}
        onChange={(e) => update("supplier", e.target.value)}
        placeholder="仕入先で検索"
      />
      <AccessInput
        id="search-department"
        label="部門"
        value={filter.department}
        onChange={(e) => update("department", e.target.value)}
        placeholder="部門で検索"
      />

      <div className="mb-3">
        <span className="access-label">条件の組み合わせ</span>
        <div className="flex gap-4">
          <label className="flex items-center gap-1 text-sm">
            <input
              type="radio"
              name="filter-mode"
              checked={filter.mode === "AND"}
              onChange={() => onChange({ ...filter, mode: "AND" })}
            />
            AND
          </label>
          <label className="flex items-center gap-1 text-sm">
            <input
              type="radio"
              name="filter-mode"
              checked={filter.mode === "OR"}
              onChange={() => onChange({ ...filter, mode: "OR" })}
            />
            OR
          </label>
        </div>
      </div>

      <AccessButton variant="orange" onClick={onClear} className="w-full">
        条件クリア
      </AccessButton>
    </AccessPanel>
  );
}
