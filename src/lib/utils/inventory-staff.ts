import type {
  InventoryStaff,
  InventoryStaffFormData,
  InventoryStaffSearchFilter,
} from "@/lib/types/inventory-staff";
import { normalizeStaffCode, normalizeStaffName } from "@/lib/inventory/staff-code";

function matchesField(value: string, query: string): boolean {
  if (!query.trim()) return true;
  return value.toLowerCase().includes(query.trim().toLowerCase());
}

export function filterInventoryStaff(
  rows: InventoryStaff[],
  filter: InventoryStaffSearchFilter
): InventoryStaff[] {
  const conditions = [
    (row: InventoryStaff) => matchesField(row.staff_code, filter.staffCode),
    (row: InventoryStaff) => matchesField(row.staff_name, filter.staffName),
  ];
  const fields = [filter.staffCode, filter.staffName];
  const active = conditions.filter((_, index) => fields[index].trim() !== "");
  if (active.length === 0) return rows;
  return rows.filter((row) =>
    filter.mode === "AND" ? active.every((test) => test(row)) : active.some((test) => test(row))
  );
}

export function inventoryStaffToFormData(row: InventoryStaff): InventoryStaffFormData {
  return {
    staff_code: row.staff_code,
    staff_name: row.staff_name,
  };
}

export function normalizeInventoryStaffForm(data: InventoryStaffFormData): InventoryStaffFormData {
  return {
    staff_code: normalizeStaffCode(data.staff_code),
    staff_name: normalizeStaffName(data.staff_name),
  };
}
