/**
 * 紙スキャンの履歴（読み取った直後の結果 recognized と、修正して登録した内容 confirmed）から、
 * 「読み取り結果 → 直した後の値」の記録を集計する（画面・DB に依存しない純粋な処理）。
 */
import {
  correctionKey,
  type CorrectionEntry,
  type DictionaryCorrections,
  type DictionaryField,
} from "./candidates";
import { normalizeRedText } from "./red-note";

export type HistoryJson = Record<string, unknown> | null | undefined;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function pick(json: HistoryJson, ...path: string[]): string {
  let current: unknown = json;
  for (const key of path) {
    if (current === null || typeof current !== "object") {
      return "";
    }
    current = (current as Record<string, unknown>)[key];
  }
  return text(current);
}

/** 履歴1件から、項目ごとの「読み取り → 直した値」を取り出す */
export function correctionPairsOf(
  recognized: HistoryJson,
  confirmed: HistoryJson
): { field: DictionaryField; read: string; fixed: string }[] {
  const pairs: { field: DictionaryField; read: string; fixed: string }[] = [
    { field: "customers", read: pick(recognized, "requester", "value"), fixed: pick(confirmed, "customer") },
    { field: "sites", read: pick(recognized, "site", "value"), fixed: pick(confirmed, "site") },
    {
      field: "models",
      read: pick(recognized, "model", "value") || pick(recognized, "model", "raw"),
      fixed: pick(confirmed, "equipment"),
    },
    {
      field: "inspections",
      read: pick(recognized, "inspection", "value") || pick(recognized, "inspection", "raw"),
      fixed: pick(confirmed, "inspection"),
    },
    {
      field: "redNotes",
      read: normalizeRedText(pick(recognized, "red", "text")),
      fixed: normalizeRedText(pick(confirmed, "redNote")),
    },
  ];
  return pairs.filter(
    (p) => p.read && p.fixed && correctionKey(p.read, p.field) !== correctionKey(p.fixed, p.field)
  );
}

/** 履歴の行（recognized / confirmed）から、修正の記録を集計する */
export function buildCorrections(rows: { recognized: HistoryJson; confirmed: HistoryJson }[]): DictionaryCorrections {
  const result: DictionaryCorrections = { customers: {}, sites: {}, models: {}, inspections: {}, redNotes: {} };
  for (const row of rows) {
    for (const { field, read, fixed } of correctionPairsOf(row.recognized, row.confirmed)) {
      const key = correctionKey(read, field);
      const entries: CorrectionEntry[] = result[field][key] ?? [];
      const same = entries.find((e) => e.value === fixed);
      if (same) {
        same.count += 1;
      } else {
        entries.push({ value: fixed, count: 1 });
      }
      result[field][key] = entries;
    }
  }
  return result;
}

