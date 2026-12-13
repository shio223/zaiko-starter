import { authedFetch } from "@/lib/api/authed-fetch";
import type {
  BusinessDayOverride,
  BusinessDayOverridesMap,
} from "@/lib/schedule/business-days";

export async function fetchBusinessDayOverrides(
  fromDate: string,
  toDate: string
): Promise<{ overrides: BusinessDayOverridesMap; supported: boolean; canEdit: boolean }> {
  const params = new URLSearchParams({ from: fromDate, to: toDate });
  const res = await authedFetch(`/api/bff/schedule-business-days?${params}`);
  const body = (await res.json()) as {
    data?: BusinessDayOverride[];
    supported?: boolean;
    canEdit?: boolean;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  const overrides: BusinessDayOverridesMap = {};
  for (const row of body.data ?? []) {
    overrides[row.override_date] = {
      override_date: row.override_date,
      is_business_day: Boolean(row.is_business_day),
      note: row.note ?? "",
    };
  }
  return {
    overrides,
    supported: body.supported !== false,
    canEdit: Boolean(body.canEdit),
  };
}

export async function saveBusinessDayOverrides(input: {
  upsert?: Array<{ override_date: string; is_business_day: boolean; note?: string }>;
  removeDates?: string[];
}): Promise<void> {
  const res = await authedFetch("/api/bff/schedule-business-days", {
    method: "PUT",
    body: JSON.stringify(input),
  });
  const body = (await res.json()) as { error?: string };
  if (!res.ok) {
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
}
