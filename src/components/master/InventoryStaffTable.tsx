"use client";

import type { InventoryStaff } from "@/lib/types/inventory-staff";

type InventoryStaffTableProps = {
  rows: InventoryStaff[];
  selectedId?: string | null;
  onSelect: (row: InventoryStaff) => void;
  onEdit?: (row: InventoryStaff) => void;
};

export function InventoryStaffTable({
  rows,
  selectedId,
  onSelect,
  onEdit,
}: InventoryStaffTableProps) {
  if (rows.length === 0) {
    return (
      <div className="access-panel p-4 text-center text-sm">
        担当者マスタにデータがありません。新規登録から追加してください。
      </div>
    );
  }

  return (
    <div className="table-scroll-wrapper access-panel flex-1">
      <p className="master-table-hint">行をクリックで選択 / ダブルクリックで編集</p>
      <table className="access-table">
        <thead>
          <tr>
            <th>担当者コード</th>
            <th>担当者名</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className={selectedId === row.id ? "selected" : ""}
              onClick={() => onSelect(row)}
              onDoubleClick={() => onEdit?.(row)}
              style={{ cursor: "pointer" }}
            >
              <td>{row.staff_code}</td>
              <td>{row.staff_name}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
