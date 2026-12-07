/**
 * unregistered_entries 読取（BFF 経由）
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type {
  UnregisteredEntry,
  UnregisteredEntryFilter,
  UnregisteredEntriesPage,
} from "@/lib/types/unregistered-entry";

const DEFAULT_PAGE_SIZE = 50;

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(
      typeof (data as { error?: string }).error === "string"
        ? (data as { error: string }).error
        : `HTTP ${res.status}`
    );
  }
  return data;
}

export async function fetchUnregisteredEntriesPage(input: {
  filter: UnregisteredEntryFilter;
  page?: number;
  pageSize?: number;
}): Promise<UnregisteredEntriesPage> {
  const page = input.page ?? 0;
  const pageSize = input.pageSize ?? DEFAULT_PAGE_SIZE;
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  const f = input.filter;
  if (f.partNumber.trim()) params.set("partNumber", f.partNumber.trim());
  if (f.shelfCode.trim()) params.set("shelfCode", f.shelfCode.trim());
  if (f.mode === "1" || f.mode === "2" || f.mode === "3") params.set("mode", f.mode);
  if (f.status === "open" || f.status === "resolved") params.set("status", f.status);
  if (f.dateFrom) params.set("dateFrom", f.dateFrom);
  if (f.dateTo) params.set("dateTo", f.dateTo);

  const res = await authedFetch(`/api/bff/unregistered-entries?${params}`);
  const body = await readJson<{
    rows: UnregisteredEntry[];
    total: number;
    page: number;
    pageSize: number;
  }>(res);

  return {
    rows: body.rows ?? [],
    total: body.total ?? 0,
    page: body.page ?? page,
    pageSize: body.pageSize ?? pageSize,
  };
}

export const unregisteredEntriesPageSize = DEFAULT_PAGE_SIZE;
