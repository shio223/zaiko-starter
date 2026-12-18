import { authedFetch } from "@/lib/api/authed-fetch";
import type { InventoryStaff, InventoryStaffFormData } from "@/lib/types/inventory-staff";
import { isSameStaffCode } from "@/lib/inventory/staff-code";

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : `HTTP ${res.status}`
    );
  }
  return data;
}

export async function fetchInventoryStaff(): Promise<InventoryStaff[]> {
  const res = await authedFetch("/api/bff/inventory-staff");
  const body = await readJson<{ data: InventoryStaff[] }>(res);
  return body.data ?? [];
}

export async function fetchInventoryStaffById(id: string): Promise<InventoryStaff | null> {
  const res = await authedFetch(`/api/bff/inventory-staff/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  const body = await readJson<{ data: InventoryStaff | null }>(res);
  return body.data ?? null;
}

export async function isInventoryStaffCodeTaken(
  staffCode: string,
  excludeId?: string
): Promise<boolean> {
  const rows = await fetchInventoryStaff();
  return rows.some(
    (row) => isSameStaffCode(row.staff_code, staffCode) && (!excludeId || row.id !== excludeId)
  );
}

export async function createInventoryStaff(input: InventoryStaffFormData): Promise<InventoryStaff> {
  const res = await authedFetch("/api/bff/inventory-staff", {
    method: "POST",
    body: JSON.stringify(input),
  });
  const body = await readJson<{ data: InventoryStaff }>(res);
  return body.data;
}

export async function updateInventoryStaff(
  id: string,
  input: InventoryStaffFormData
): Promise<InventoryStaff> {
  const res = await authedFetch(`/api/bff/inventory-staff/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  const body = await readJson<{ data: InventoryStaff }>(res);
  return body.data;
}

export async function deleteInventoryStaff(id: string): Promise<void> {
  const res = await authedFetch(`/api/bff/inventory-staff/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await readJson<{ ok: boolean }>(res);
}
