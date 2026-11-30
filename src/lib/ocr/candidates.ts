/**
 * 読み取った文字列を、既存データ（辞書）と照合して候補を出す。
 * 手書き漢字の誤読（山→小 など）が1〜2文字あっても、同じ文字が多く合えば候補に出る。
 */
import { normalizeKey, normalizeModelKey } from "./text-normalize";

export type Candidate = { value: string; score: number };

/** 辞書の元データ。将来、社内の会社名・型番一覧などの別の元データを足せるようにしている */
export type ScanDictionary = {
  customers: string[];
  sites: string[];
  models: string[];
  inspections: string[];
  /** 赤文字のメモ（「3日目/3日」など） */
  redNotes: string[];
};

/** 辞書の取得元（既存のスケジュール、将来の会社名一覧など） */
export type DictionarySource = {
  id: string;
  load: () => Promise<Partial<ScanDictionary>>;
};

export const EMPTY_DICTIONARY: ScanDictionary = {
  customers: [],
  sites: [],
  models: [],
  inspections: [],
  redNotes: [],
};

/** 点検区分・作業内容のよく使う語（辞書に無い初回でも候補に出す） */
export const DEFAULT_INSPECTION_WORDS = [
  "中間",
  "整備",
  "洗浄",
  "点検",
  "修理",
  "分解",
  "交換",
  "清掃",
  "オーバーホール",
  "1年点検",
  "2年点検",
  "3年点検",
];

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const v = raw.trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/** 複数の取得元から辞書を作る（取得に失敗した取得元は無視する） */
export async function buildDictionary(sources: DictionarySource[]): Promise<ScanDictionary> {
  const parts = await Promise.all(
    sources.map((s) =>
      s.load().catch((err) => {
        console.warn(`[scan] dictionary source "${s.id}" failed`, err);
        return {} as Partial<ScanDictionary>;
      })
    )
  );
  return {
    customers: unique(parts.flatMap((p) => p.customers ?? [])),
    sites: unique(parts.flatMap((p) => p.sites ?? [])),
    models: unique(parts.flatMap((p) => p.models ?? [])),
    inspections: unique([...DEFAULT_INSPECTION_WORDS, ...parts.flatMap((p) => p.inspections ?? [])]),
    redNotes: unique(parts.flatMap((p) => p.redNotes ?? [])),
  };
}

function levenshtein(a: string[], b: string[]): number {
  if (a.length === 0) {
    return b.length;
  }
  if (b.length === 0) {
    return a.length;
  }
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

function dice(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) {
    return 0;
  }
  const counts = new Map<string, number>();
  for (const x of a) {
    counts.set(x, (counts.get(x) ?? 0) + 1);
  }
  let overlap = 0;
  for (const x of b) {
    const left = counts.get(x) ?? 0;
    if (left > 0) {
      overlap += 1;
      counts.set(x, left - 1);
    }
  }
  return (2 * overlap) / (a.length + b.length);
}

function bigrams(chars: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < chars.length; i += 1) {
    out.push(chars[i] + chars[i + 1]);
  }
  return out;
}

/** 2つのキー（正規化済み）の近さ（0〜1） */
export function keySimilarity(ka: string, kb: string): number {
  if (!ka || !kb) {
    return 0;
  }
  if (ka === kb) {
    return 1;
  }
  const a = Array.from(ka);
  const b = Array.from(kb);
  const lev = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  const uni = dice(a, b);
  const bi = dice(bigrams(a), bigrams(b));
  let score = 0.4 * uni + 0.3 * bi + 0.3 * lev;
  // 片方が他方に含まれる（社名の一部だけ読めた、など）
  const shorter = a.length <= b.length ? ka : kb;
  const longer = a.length <= b.length ? kb : ka;
  if (shorter.length >= 3 && longer.includes(shorter)) {
    score = Math.max(score, 0.7 + 0.25 * (shorter.length / longer.length));
  }
  return Math.min(score, 0.99);
}

export type RankOptions = {
  limit?: number;
  minScore?: number;
  /** 型番用（英数字・ローマ数字の比較） */
  model?: boolean;
};

/** 読み取り結果 query に近い辞書の語を、近い順に返す */
export function rankCandidates(
  query: string,
  pool: string[],
  options: RankOptions = {}
): Candidate[] {
  const limit = options.limit ?? 3;
  const minScore = options.minScore ?? 0.4;
  const key = options.model ? normalizeModelKey : normalizeKey;
  const qk = key(query);
  if (!qk) {
    return [];
  }
  const scored: Candidate[] = [];
  for (const value of pool) {
    const score = keySimilarity(qk, key(value));
    if (score >= minScore) {
      scored.push({ value, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.value.localeCompare(b.value));
  return scored.slice(0, limit);
}
