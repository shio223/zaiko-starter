import { authedFetch } from "@/lib/api/authed-fetch";
import type { SmartpassExclusion, SmartpassItem } from "@/lib/smartpass/catalog";

export type SmartpassBundle = {
  items: SmartpassItem[];
  exclusions: SmartpassExclusion[];
};

export type SmartpassPair = {
  product_id: string;
  smartpass_item_id: string;
};

export class SmartpassRequestError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "SmartpassRequestError";
    this.code = code;
  }
}

export async function fetchSmartpassBundle(): Promise<SmartpassBundle> {
  const res = await authedFetch("/api/bff/smartpass");
  const body = (await res.json()) as SmartpassBundle & { error?: string; code?: string };
  if (!res.ok) {
    throw new SmartpassRequestError(
      typeof body.error === "string" ? body.error : `HTTP ${res.status}`,
      body.code
    );
  }
  return {
    items: body.items ?? [],
    exclusions: body.exclusions ?? [],
  };
}

export async function saveSmartpassExclusions(
  action: "exclude" | "restore",
  pairs: SmartpassPair[]
): Promise<void> {
  const res = await authedFetch("/api/bff/smartpass/exclusions", {
    method: "POST",
    body: JSON.stringify({ action, pairs }),
  });
  const body = (await res.json()) as { error?: string; code?: string };
  if (!res.ok) {
    throw new SmartpassRequestError(
      typeof body.error === "string" ? body.error : `HTTP ${res.status}`,
      body.code
    );
  }
}
