import { authedFetch } from "@/lib/api/authed-fetch";
import type {
  SmartpassExclusion,
  SmartpassItem,
  SmartpassManualLink,
} from "@/lib/smartpass/catalog";

export type SmartpassBundle = {
  items: SmartpassItem[];
  exclusions: SmartpassExclusion[];
  manualLinks: SmartpassManualLink[];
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
    manualLinks: body.manualLinks ?? [],
  };
}

export async function saveSmartpassManualEdit(input: {
  productId: string;
  itemId: string | null;
  parentPartNumber: string;
  modelNumber: string;
  modelName: string;
  standardAmount: string;
  expectedUpdatedAt: string | null;
  expectedExistingItemId: string | null;
  expectedParentPartNumber: string;
  expectedModelNumber: string;
  expectedModelName: string;
  expectedStandardAmount: string;
  expectedOrderAmount: string;
  expectedSiblings: Array<{
    id: string;
    updatedAt: string;
    standardAmount: string;
    orderAmount: string;
  }>;
  expectedAmountItemCount: number;
  expectedLinkedCount: number;
  expectedManualLinkCount: number;
}): Promise<void> {
  const res = await authedFetch("/api/bff/smartpass/manual", {
    method: "POST",
    body: JSON.stringify(input),
  });
  const body = (await res.json()) as { error?: string; code?: string };
  if (!res.ok) {
    throw new SmartpassRequestError(
      typeof body.error === "string" ? body.error : `HTTP ${res.status}`,
      body.code
    );
  }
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
