"use client";

import type { InventoryStaffFormData } from "@/lib/types/inventory-staff";
import type { InventoryStaffFormErrors } from "@/lib/utils/inventory-staff-validation";
import { AccessInput } from "@/components/ui/AccessInput";
import { AccessPanel } from "@/components/ui/AccessPanel";

type InventoryStaffFormProps = {
  data: InventoryStaffFormData;
  onChange: (data: InventoryStaffFormData) => void;
  errors?: InventoryStaffFormErrors;
  disabled?: boolean;
};

export function InventoryStaffForm({
  data,
  onChange,
  errors = {},
  disabled = false,
}: InventoryStaffFormProps) {
  return (
    <AccessPanel title="担当者情報入力" className="product-form-panel">
      <div className="product-form-grid">
        <AccessInput
          id="staff_code"
          label="担当者コード"
          type="text"
          inputMode="text"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={data.staff_code}
          onChange={(e) => onChange({ ...data, staff_code: e.target.value })}
          disabled={disabled}
          error={errors.staff_code}
          required
        />
        <AccessInput
          id="staff_name"
          label="担当者名"
          type="text"
          value={data.staff_name}
          onChange={(e) => onChange({ ...data, staff_name: e.target.value })}
          disabled={disabled}
          error={errors.staff_name}
          required
        />
      </div>
      <p className="mt-2 text-xs text-slate-600">
        コードは文字として保存します。01 や 0007 の先頭の 0 はそのまま残ります。
      </p>
    </AccessPanel>
  );
}
