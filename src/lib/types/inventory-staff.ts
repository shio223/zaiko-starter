/** 在庫の担当者マスタ。スケジュールの社員マスタとは別。 */

export type InventoryStaff = {
  id: string;
  staff_code: string;
  staff_name: string;
  created_at: string;
  updated_at: string;
};

export type InventoryStaffFormData = {
  staff_code: string;
  staff_name: string;
};

export type InventoryStaffSearchFilter = {
  staffCode: string;
  staffName: string;
  mode: "AND" | "OR";
};

export const emptyInventoryStaffForm: InventoryStaffFormData = {
  staff_code: "",
  staff_name: "",
};
