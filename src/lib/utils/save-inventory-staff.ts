import {
  createInventoryStaff,
  isInventoryStaffCodeTaken,
  updateInventoryStaff,
} from "@/lib/supabase/inventory-staff";
import type { InventoryStaffFormData } from "@/lib/types/inventory-staff";
import { normalizeInventoryStaffForm } from "@/lib/utils/inventory-staff";
import {
  formatInventoryStaffSaveError,
  hasInventoryStaffFormErrors,
  validateInventoryStaffForm,
  type InventoryStaffFormErrors,
} from "@/lib/utils/inventory-staff-validation";

type SaveResult =
  | { ok: true }
  | { ok: false; errors: InventoryStaffFormErrors }
  | { ok: false; message: string };

export async function saveNewInventoryStaff(formData: InventoryStaffFormData): Promise<SaveResult> {
  const normalized = normalizeInventoryStaffForm(formData);
  const errors = validateInventoryStaffForm(normalized);
  if (hasInventoryStaffFormErrors(errors)) return { ok: false, errors };
  try {
    if (await isInventoryStaffCodeTaken(normalized.staff_code)) {
      return { ok: false, errors: { staff_code: "同じ担当者コードが既に登録されています。" } };
    }
    await createInventoryStaff(normalized);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: formatInventoryStaffSaveError(err) };
  }
}

export async function saveExistingInventoryStaff(
  id: string,
  formData: InventoryStaffFormData
): Promise<SaveResult> {
  const normalized = normalizeInventoryStaffForm(formData);
  const errors = validateInventoryStaffForm(normalized);
  if (hasInventoryStaffFormErrors(errors)) return { ok: false, errors };
  try {
    if (await isInventoryStaffCodeTaken(normalized.staff_code, id)) {
      return { ok: false, errors: { staff_code: "同じ担当者コードが既に登録されています。" } };
    }
    await updateInventoryStaff(id, normalized);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: formatInventoryStaffSaveError(err) };
  }
}
