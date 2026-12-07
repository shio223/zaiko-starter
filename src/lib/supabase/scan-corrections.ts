/**
 * 紙スキャンの過去修正履歴（BFF 経由）
 */
import type { DictionarySource } from "@/lib/ocr/candidates";
import { buildCorrections, type HistoryJson } from "@/lib/ocr/correction-history";
import { authedFetch } from "@/lib/api/authed-fetch";

export const scanCorrectionSource: DictionarySource = {
  id: "paper-scan-corrections",
  load: async () => {
    try {
      const res = await authedFetch("/api/bff/paper-scans?mode=corrections");
      if (!res.ok) {
        return {};
      }
      const body = (await res.json()) as {
        rows?: { recognized: HistoryJson; confirmed: HistoryJson }[];
      };
      return {
        corrections: buildCorrections(body.rows ?? []),
      };
    } catch {
      return {};
    }
  },
};
