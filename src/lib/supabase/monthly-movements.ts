/**
 * 月別移動量（BFF 経由）
 */
import { authedFetch } from "@/lib/api/authed-fetch";
import type {
  MonthlyMovementFilter,
  MonthlyMovementRow,
} from "@/lib/types/monthly-movement";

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

/** Asia/Tokyo の年月文字列 YYYY-MM（表示用ユーティリティ） */
export function toTokyoYearMonth(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/** 年月一覧（新しい順） */
export async function fetchMonthlyMovementMonths(): Promise<string[]> {
  const res = await authedFetch("/api/bff/monthly-movements?months=1");
  const body = await readJson<{ months: string[] }>(res);
  return body.months ?? [];
}

export async function fetchMonthlyMovements(
  filter: MonthlyMovementFilter
): Promise<MonthlyMovementRow[]> {
  const params = new URLSearchParams();
  if (filter.yearMonth.trim()) params.set("yearMonth", filter.yearMonth.trim());
  if (filter.partNumber.trim()) params.set("partNumber", filter.partNumber.trim());
  if (filter.productName.trim()) params.set("productName", filter.productName.trim());
  const res = await authedFetch(`/api/bff/monthly-movements?${params}`);
  const body = await readJson<{ rows: MonthlyMovementRow[] }>(res);
  return body.rows ?? [];
}
