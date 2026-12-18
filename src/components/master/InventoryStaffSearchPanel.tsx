"use client";

import type { InventoryStaffSearchFilter } from "@/lib/types/inventory-staff";
import { AccessButton } from "@/components/ui/AccessButton";
import { AccessInput } from "@/components/ui/AccessInput";
import { AccessPanel } from "@/components/ui/AccessPanel";

type InventoryStaffSearchPanelProps = {
  filter: InventoryStaffSearchFilter;
  onChange: (filter: InventoryStaffSearchFilter) => void;
  onClear: () => void;
};

export function InventoryStaffSearchPanel({
  filter,
  onChange,
  onClear,
}: InventoryStaffSearchPanelProps) {
  return (
    <AccessPanel title="検索・絞り込み" className="search-filter-panel">
      <AccessInput
        id="staff-search-code"
        label="担当者コード"
        type="text"
        inputMode="text"
        autoComplete="off"
        value={filter.staffCode}
        onChange={(e) => onChange({ ...filter, staffCode: e.target.value })}
        placeholder="コードで検索"
      />
      <AccessInput
        id="staff-search-name"
        label="担当者名"
        value={filter.staffName}
        onChange={(e) => onChange({ ...filter, staffName: e.target.value })}
        placeholder="名前で検索"
      />
      <div className="mb-3">
        <span className="access-label">条件の組み合わせ</span>
        <div className="flex gap-4">
          <label className="flex items-center gap-1 text-sm">
            <input
              type="radio"
              name="staff-filter-mode"
              checked={filter.mode === "AND"}
              onChange={() => onChange({ ...filter, mode: "AND" })}
            />
            AND
          </label>
          <label className="flex items-center gap-1 text-sm">
            <input
              type="radio"
              name="staff-filter-mode"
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
