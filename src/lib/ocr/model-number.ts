/**
 * 機器の型番（英数字・ハイフン・ローマ数字）の読み取り結果を整え、確からしさを判断する。
 *
 * 型番の欄は、NDLOCR-Lite（手書きに強い）と、使う文字を英数字に限定した PP-OCRv5 の
 * 両方で読み、O/0・I/1・S/5・Ⅱ/Ⅲ などの紛らわしい字を同じものとして比べる。
 * - 既存の型番（辞書）と一致 → その型番
 * - 2つの読み取りが一致 → その読み取り
 * - どちらでもない → 値は空にして候補だけ出す（勝手に確定しない）
 */
import { correctionCandidates, keySimilarity, usageBonus, type Candidate, type ScanDictionary } from "./candidates";
import { toDisplayText } from "./text-normalize";

/** 型番の読み取りで使う文字（英大文字・数字・ハイフン・ローマ数字・括弧など） */
export const CHARS_MODEL = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-ⅡⅢⅣ()/.";

export type ModelReading = { text: string; confidence: number };

export type ModelResult = {
  /** 確定できた型番。不確かなときは空 */
  value: string;
  confidence: number;
  candidates: Candidate[];
  /** 読み取りが割れていて、型番を確定しなかった */
  uncertain: boolean;
  /** 最初の読み取り（修正前の記録用） */
  rawText: string;
};

/** 表示用に整える：全角→半角、英字は大文字、ハイフン・空白をそろえる（ローマ数字は残す） */
export function cleanModelText(text: string): string {
  return toDisplayText(text)
    .replace(/[‐‑‒–—―−ーｰ]/g, "-")
    .replace(/[a-z]/g, (c) => c.toUpperCase())
    .replace(/\s*-\s*/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** 紛らわしい字（英字と数字、ローマ数字）を同じ字にそろえた比較用のキー */
const FOLD: Record<string, string> = { O: "0", Q: "0", I: "1", L: "1", "|": "1", S: "5", Z: "2", B: "8" };

export function foldModelKey(text: string): string {
  return cleanModelText(text)
    .normalize("NFKC") // Ⅱ → II
    .toUpperCase()
    .replace(/[\s\-().,/]/g, "")
    .replace(/[OQILSZB|]/g, (c) => FOLD[c] ?? c);
}

/** 型番らしい読み取りか（英数字が3文字以上・数字を含み、大半が英数字） */
export function isModelLike(text: string): boolean {
  const t = cleanModelText(text).normalize("NFKC").replace(/\s+/g, "");
  if (!t) {
    return false;
  }
  const ascii = t.match(/[A-Z0-9]/g)?.length ?? 0;
  const symbols = t.match(/[-()/.]/g)?.length ?? 0;
  return ascii >= 3 && /[0-9]/.test(t) && (ascii + symbols) / t.length >= 0.7;
}

/** 英字の並びの中の数字は英字に、数字の並びの中の英字は数字に直した形（候補として出す） */
export function positionalFix(text: string): string {
  const toDigit: Record<string, string> = { O: "0", Q: "0", I: "1", L: "1", S: "5", Z: "2", B: "8" };
  const toLetter: Record<string, string> = { "0": "O", "1": "I", "5": "S", "2": "Z", "8": "B" };
  const chars = Array.from(text);
  const isDigit = (c?: string) => c !== undefined && /[0-9]/.test(c);
  const isLetter = (c?: string) => c !== undefined && /[A-Z]/.test(c);
  return chars
    .map((c, i) => {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      if (toDigit[c] && isDigit(prev) && isDigit(next)) {
        return toDigit[c];
      }
      if (toLetter[c] && isLetter(prev) && isLetter(next)) {
        return toLetter[c];
      }
      return c;
    })
    .join("");
}

/** 英数字の後ろにある「II」「III」（ハイフンの前・末尾）をローマ数字にした形 */
export function romanVariant(text: string): string {
  return text.replace(/([0-9A-Z-]) ?(III|II)(?=-|$)/g, (_, head: string, roman: string) =>
    head + (roman === "III" ? "Ⅲ" : "Ⅱ")
  );
}

/** 手書きの「Ⅱ」は L・D・U・11 などに読まれやすい（数字の後ろの末尾1〜2文字） */
const ROMAN_LOOKALIKE = /([0-9])(L|D|U|H|11|1I|I1|LL)$/;

/** 末尾が手書きの「Ⅱ」の読み違いかもしれない形なら、Ⅱ に直した形 */
export function romanLookalikeVariant(text: string): string | null {
  return ROMAN_LOOKALIKE.test(text) ? text.replace(ROMAN_LOOKALIKE, "$1Ⅱ") : null;
}

/** 既存の型番のうち、紛らわしい字をそろえて比べて近いもの */
export function rankModelCandidates(
  query: string,
  pool: string[],
  limit = 3,
  minScore = 0.6,
  usage?: Record<string, number>
): Candidate[] {
  const qk = foldModelKey(query);
  if (!qk) {
    return [];
  }
  const scored: Candidate[] = [];
  for (const value of pool) {
    const similarity = keySimilarity(qk, foldModelKey(value));
    if (similarity >= minScore) {
      // 似た型番どうしの中で、よく使われるものを少しだけ上にする（別機種の型番を同一視しない小さな加点）
      const bonus = similarity >= 1 ? 0 : usageBonus(usage?.[value]);
      scored.push({ value, score: Math.min(0.99, similarity + bonus) });
    }
  }
  scored.sort((a, b) => b.score - a.score || (usage?.[b.value] ?? 0) - (usage?.[a.value] ?? 0) || a.value.localeCompare(b.value));
  return scored.slice(0, limit);
}

function uniqueCandidates(list: Candidate[], limit: number): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const c of list) {
    const v = c.value.trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push({ value: v, score: c.score });
    }
  }
  return out.slice(0, limit);
}

/**
 * 同じ場所の読み取りから型番を決める。
 * primary は NDLOCR-Lite、alts は英数字に限定した PP-OCRv5（補正前・補正後）の読み取り。
 * 型番らしい読み取りが無ければ null（型番の無い用紙では作らない）。
 */
export function resolveModel(
  primary: ModelReading,
  alts: ModelReading[],
  pool: string[],
  dictionary?: Pick<ScanDictionary, "usage" | "corrections">
): ModelResult | null {
  const main = { text: cleanModelText(primary.text), confidence: primary.confidence };
  const others = alts
    .map((r) => ({ text: cleanModelText(r.text), confidence: r.confidence }))
    .filter((r) => r.text);
  const all = [main, ...others].filter((r) => r.text);
  const rs = all.filter((r) => isModelLike(r.text));
  if (rs.length === 0) {
    return null;
  }
  const rawText = all[0]?.text ?? rs[0].text;
  // 候補：過去に人が直した同じ読み間違い（完全に同じ読み取りのときだけ）→ 既存の型番との近さ
  const usage = dictionary?.usage?.models;
  const fixes = dictionary
    ? rs.flatMap((r) => correctionCandidates(r.text, "models", dictionary, { model: true }))
    : [];
  const ranked = uniqueCandidates(
    [
      ...fixes,
      ...rs.flatMap((r) => rankModelCandidates(r.text, pool, 3, 0.6, usage)).sort((a, b) => b.score - a.score),
    ],
    3
  );

  // 既存の型番と（紛らわしい字をそろえて）完全に一致
  for (const r of rs) {
    const key = foldModelKey(r.text);
    const hit = pool.find((v) => foldModelKey(v) === key);
    if (hit) {
      return {
        value: hit,
        confidence: Math.max(0.95, r.confidence),
        candidates: uniqueCandidates([{ value: hit, score: 1 }, ...ranked], 3),
        uncertain: false,
        rawText,
      };
    }
  }

  // 末尾が「6L」のように手書きの Ⅱ の読み違いかもしれない形は、確定させずに候補から選んでもらう
  const lookalikeResult = (text: string): ModelResult | null => {
    const v = romanLookalikeVariant(text);
    if (!v) {
      return null;
    }
    return {
      value: "",
      confidence: 0,
      candidates: uniqueCandidates([{ value: v, score: 0.6 }, { value: text, score: 0.6 }, ...ranked], 4),
      uncertain: true,
      rawText,
    };
  };

  // 比べる相手がいない（英数字限定の読み取りが無い）：主の読み取りを使う
  if (others.length === 0) {
    return (
      lookalikeResult(rs[0].text) ?? {
        value: rs[0].text,
        confidence: rs[0].confidence,
        candidates: ranked,
        uncertain: false,
        rawText,
      }
    );
  }

  // 別々の認識モデル（NDLOCR-Lite と PP-OCRv5）の読み取りが一致したときだけ確定する
  // （PP-OCRv5 の補正前・補正後どうしの一致は、同じモデルなので数えない）
  const mainKey = isModelLike(main.text) ? foldModelKey(main.text) : "";
  const agreed = mainKey ? others.filter((r) => foldModelKey(r.text) === mainKey) : [];
  if (agreed.length > 0) {
    // ローマ数字を含む読み取りがあればそれを、なければ主の読み取りを表示に使う
    const shown = agreed.find((r) => /[ⅡⅢⅣ]/.test(r.text)) ?? main;
    const value = romanVariant(shown.text);
    return (
      lookalikeResult(value) ?? {
        value,
        confidence: Math.max(main.confidence, ...agreed.map((r) => r.confidence)),
        candidates: ranked,
        uncertain: false,
        rawText,
      }
    );
  }

  // 割れている：値は空にして、候補（既存の型番 → 読み取り → 紛らわしい字を直した形）を出す
  const variants: Candidate[] = [];
  for (const r of rs) {
    variants.push({ value: r.text, score: r.confidence });
  }
  for (const r of rs) {
    for (const v of [
      positionalFix(r.text),
      romanVariant(r.text),
      romanVariant(positionalFix(r.text)),
      romanLookalikeVariant(r.text) ?? r.text,
    ]) {
      if (v !== r.text) {
        variants.push({ value: v, score: r.confidence * 0.9 });
      }
    }
  }
  return {
    value: "",
    confidence: 0,
    candidates: uniqueCandidates([...ranked, ...variants], 6),
    uncertain: true,
    rawText,
  };
}
