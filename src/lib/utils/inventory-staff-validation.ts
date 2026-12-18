import type { InventoryStaffFormData } from "@/lib/types/inventory-staff";
import { validateStaffCode, validateStaffName } from "@/lib/inventory/staff-code";

export type InventoryStaffFormErrors = Partial<Record<keyof InventoryStaffFormData, string>>;

export function validateInventoryStaffForm(data: InventoryStaffFormData): InventoryStaffFormErrors {
  const errors: InventoryStaffFormErrors = {};
  const codeError = validateStaffCode(data.staff_code);
  const nameError = validateStaffName(data.staff_name);
  if (codeError) errors.staff_code = codeError;
  if (nameError) errors.staff_name = nameError;
  return errors;
}

export function hasInventoryStaffFormErrors(errors: InventoryStaffFormErrors): boolean {
  return Object.keys(errors).length > 0;
}

export function formatInventoryStaffSaveError(err: unknown): string {
  if (!(err instanceof Error)) return "保存に失敗しました。";
  if (
    err.message.includes("idx_inventory_staff_code_unique") ||
    err.message.includes("duplicate key")
  ) {
    return "同じ担当者コードが既に登録されています。別のコードを入力してください。";
  }
  return err.message;
}
