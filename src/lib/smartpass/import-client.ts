import { authedFetch } from "@/lib/api/authed-fetch";
import {
  assertSmartpassCsvPayloadSize,
  type SmartpassCsvAmountChange,
  type SmartpassCsvExtract,
  type SmartpassCsvExtractedRow,
  type SmartpassCsvIssue,
} from "@/lib/smartpass/csv-import";

export type SmartpassCsvPreview = {
  filename: string;
  sourceRowCount: number;
  newCount: number;
  registeredCount: number;
  amountUpdateCount: number;
  duplicateCount: number;
  errorCount: number;
  conflictCount: number;
  hasStandardAmountColumn: boolean;
  hasOrderAmountColumn: boolean;
  amountOrigin: "columns" | "item-history";
  unmatchedCount: number;
  matchedParentCount: number;
  unchangedCount: number;
  missingAmountCount: number;
  parentMatchCount: number;
  partMatchCount: number;
  errors: SmartpassCsvIssue[];
  conflicts: SmartpassCsvExtractedRow[];
  unmatched: SmartpassCsvExtractedRow[];
  preview: SmartpassCsvExtractedRow[];
  updates: SmartpassCsvAmountChange[];
  unchanged: SmartpassCsvAmountChange[];
  catalogStamp: string;
};

export type SmartpassCsvImportResult = {
  importId: string | null;
  insertedCount: number;
  updatedCount: number;
  skippedDuplicateCount: number;
  replayed: boolean;
};

export class SmartpassCsvImportError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "SmartpassCsvImportError";
    this.status = status;
    this.code = code;
  }
}

export async function fetchSmartpassImportAccess(): Promise<boolean> {
  const res = await fetch("/api/bff/smartpass/import", {
    credentials: "include",
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as { canImport?: boolean };
  return res.ok && body.canImport === true;
}

export async function previewSmartpassCsvImport(
  filename: string,
  extract: SmartpassCsvExtract
): Promise<SmartpassCsvPreview> {
  const payload = { filename, ...extract };
  assertSmartpassCsvPayloadSize(payload);
  const res = await authedFetch("/api/bff/smartpass/import/preview", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const body = await readJson(res);
  if (!res.ok) {
    throw new SmartpassCsvImportError(errorMessage(res, body), res.status, body.code);
  }
  return body as SmartpassCsvPreview;
}

export async function startSmartpassCsvImport(
  filename: string,
  extract: SmartpassCsvExtract,
  requestId: string,
  expectedCatalogStamp: string
): Promise<SmartpassCsvImportResult> {
  const payload = { filename, ...extract, requestId, expectedCatalogStamp };
  assertSmartpassCsvPayloadSize(payload);
  const res = await authedFetch("/api/bff/smartpass/import", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const body = await readJson(res);
  if (!res.ok) {
    throw new SmartpassCsvImportError(errorMessage(res, body), res.status, body.code);
  }
  return {
    importId: typeof body.importId === "string" ? body.importId : null,
    insertedCount: Number(body.insertedCount ?? 0),
    updatedCount: Number(body.updatedCount ?? 0),
    skippedDuplicateCount: Number(body.skippedDuplicateCount ?? 0),
    replayed: body.replayed === true,
  };
}

export function createSmartpassImportRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function readJson(res: Response): Promise<Record<string, unknown> & { error?: string; code?: string }> {
  if (res.status === 413) {
    return {
      error:
        "送信データが大きすぎます。登録は始めていません。ファイルを分けるか、管理者に連絡してください。",
    };
  }
  try {
    return (await res.json()) as Record<string, unknown> & { error?: string; code?: string };
  } catch {
    return { error: `HTTP ${res.status}` };
  }
}

function errorMessage(
  res: Response,
  body: { error?: string }
): string {
  return typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
}
