/**
 * 読み取った文字列を、既存データ（辞書）と照合して候補を出す。
 * 手書き漢字の誤読（山→小 など）が1〜2文字あっても、同じ文字が多く合えば候補に出る。
 */
import { normalizeKey, normalizeModelKey } from "./text-normalize";

export type Candidate = { value: string; score: number };

/** 候補を出す項目の種類 */
export type DictionaryField = "customers" | "sites" | "models" | "inspections" | "redNotes";

/** 項目ごとの「値 → 登録された回数」（よく使われる値を、似た候補の中で上に出す） */
export type DictionaryUsage = Record<DictionaryField, Record<string, number>>;

/** 過去に人が直した内容：読み取り結果（比較用キー）→ 直した後の値と回数 */
export type CorrectionEntry = { value: string; count: number };
export type DictionaryCorrections = Record<DictionaryField, Record<string, CorrectionEntry[]>>;

/** 辞書の元データ。将来、社内の会社名・型番一覧などの別の元データを足せるようにしている */
export type ScanDictionary = {
  customers: string[];
  sites: string[];
  models: string[];
  inspections: string[];
  /** 赤文字のメモ（「3日目/3日」など） */
  redNotes: string[];
  /** 登録回数（候補の並べ替えに使う。無くてもよい） */
  usage: DictionaryUsage;
  /** 過去の手動修正（同じ読み間違いが出たときの候補に使う。無くてもよい） */
  corrections: DictionaryCorrections;
};

const DICTIONARY_FIELDS: DictionaryField[] = ["customers", "sites", "models", "inspections", "redNotes"];

function emptyUsage(): DictionaryUsage {
  return { customers: {}, sites: {}, models: {}, inspections: {}, redNotes: {} };
}

function emptyCorrections(): DictionaryCorrections {
  return { customers: {}, sites: {}, models: {}, inspections: {}, redNotes: {} };
}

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
  usage: emptyUsage(),
  corrections: emptyCorrections(),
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
  const usage = emptyUsage();
  const corrections = emptyCorrections();
  for (const part of parts) {
    for (const field of DICTIONARY_FIELDS) {
      for (const [value, count] of Object.entries(part.usage?.[field] ?? {})) {
        usage[field][value] = (usage[field][value] ?? 0) + count;
      }
      for (const [key, entries] of Object.entries(part.corrections?.[field] ?? {})) {
        const merged = corrections[field][key] ?? [];
        for (const entry of entries) {
          const same = merged.find((m) => m.value === entry.value);
          if (same) {
            same.count += entry.count;
          } else {
            merged.push({ ...entry });
          }
        }
        corrections[field][key] = merged;
      }
    }
  }
  return {
    customers: unique(parts.flatMap((p) => p.customers ?? [])),
    sites: unique(parts.flatMap((p) => p.sites ?? [])),
    models: unique(parts.flatMap((p) => p.models ?? [])),
    inspections: unique([...DEFAULT_INSPECTION_WORDS, ...parts.flatMap((p) => p.inspections ?? [])]),
    redNotes: unique(parts.flatMap((p) => p.redNotes ?? [])),
    usage,
    corrections,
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
  /** 値 → 登録回数。似ている候補どうしの中で、よく使われる値を少しだけ上にする */
  usage?: Record<string, number>;
};

/** 使用回数による加点の上限。文字の近さの差（例：別機種の型番）をひっくり返さない小ささにする */
const USAGE_BONUS_MAX = 0.04;

/** 登録回数 → 加点（1回で約0.01、10回で約0.035、上限0.04） */
export function usageBonus(count: number | undefined): number {
  if (!count || count <= 0) {
    return 0;
  }
  return Math.min(USAGE_BONUS_MAX, 0.01 * Math.log2(1 + count) + 0.002 * Math.min(count, 5));
}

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
    const similarity = keySimilarity(qk, key(value));
    if (similarity >= minScore) {
      // 文字の近さが基準を超えたものだけに、よく使われる値の加点をする（完全一致は 1 のまま）
      const bonus = similarity >= 1 ? 0 : usageBonus(options.usage?.[value]);
      scored.push({ value, score: Math.min(0.99, similarity + bonus) });
    }
  }
  scored.sort((a, b) => b.score - a.score || (options.usage?.[b.value] ?? 0) - (options.usage?.[a.value] ?? 0) || a.value.localeCompare(b.value));
  return scored.slice(0, limit);
}

/**
 * 過去に人が直した内容：読み取り結果が、以前に直された読み取り結果と（比較用キーで）完全に同じときだけ、
 * 直した後の値を候補にする。似ているだけでは同一視しない（別機種・別会社の可能性があるため）。
 */
export function correctionCandidates(
  query: string,
  field: DictionaryField,
  dictionary: Pick<ScanDictionary, "corrections">,
  options: { model?: boolean; limit?: number } = {}
): Candidate[] {
  const key = options.model ? normalizeModelKey : normalizeKey;
  const qk = key(query);
  if (!qk) {
    return [];
  }
  const entries = dictionary.corrections?.[field]?.[qk] ?? [];
  return [...entries]
    .filter((e) => key(e.value) !== qk) // 読み取りと同じ値は候補にしない（入力欄に入っている）
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, options.limit ?? 2)
    .map((e) => ({ value: e.value, score: Math.min(0.98, 0.9 + usageBonus(e.count)) }));
}

/** 比較用キー（過去の修正の記録に使う。項目ごとに型番だけ別のキーにする） */
export function correctionKey(value: string, field: DictionaryField): string {
  return field === "models" ? normalizeModelKey(value) : normalizeKey(value);
}

/**
 * 項目の種類（依頼者・出頭先・機器型番・作業内容）ごとの候補：
 * 過去に直された同じ読み間違い → 文字の近さ（＋よく使われる値の加点）の順。
 */
export function rankFieldCandidates(
  query: string,
  field: Exclude<DictionaryField, "redNotes">,
  dictionary: Pick<ScanDictionary, "customers" | "sites" | "models" | "inspections" | "usage" | "corrections">,
  options: Omit<RankOptions, "usage"> = {}
): Candidate[] {
  const limit = options.limit ?? 3;
  const fixed = correctionCandidates(query, field, dictionary, { model: options.model });
  const ranked = rankCandidates(query, dictionary[field], {
    ...options,
    limit: limit + fixed.length,
    usage: dictionary.usage?.[field],
  });
  const seen = new Set<string>();
  return [...fixed, ...ranked]
    .filter((c) => (seen.has(c.value) ? false : (seen.add(c.value), true)))
    .slice(0, limit);
}
