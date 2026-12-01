/**
 * 赤文字のメモ（「3日目」「3日目/3日」など）の表記をそろえ、誤読の補正候補を出す。
 * 補正は候補として出すだけで、読み取った値は勝手に書き換えない。
 */
import { correctionCandidates, rankCandidates, type Candidate, type ScanDictionary } from "./candidates";

/** 「n日目」「n日目/m日」の形 */
const RED_PATTERN = /^(\d{1,2})日目(?:\/(\d{1,2})日)?$/;

/** 全角・空白・区切り記号をそろえる */
export function normalizeRedText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .replace(/[／]/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/|\/$/g, "");
}

/** 「n日目」「n日目/m日」の形になっているか（m 日のうち n 日目として矛盾しないか） */
export function isValidRedText(text: string): boolean {
  const m = normalizeRedText(text).match(RED_PATTERN);
  if (!m) {
    return false;
  }
  const day = Number(m[1]);
  const total = m[2] ? Number(m[2]) : null;
  return day >= 1 && (total === null || (total >= day && total <= 31));
}

/**
 * 赤文字のメモの「種類」。意味の違うものを取り違えないために使う。
 * - day: 「n日目」「n日目/m日」（何日間の何日目か）
 * - count: 「1日2台」など数量を表すもの（台・件・回・本・個・人 が付く）
 * - other: それ以外
 */
export type RedNoteKind = "day" | "count" | "other";

const COUNT_UNIT = /[台件回本個人式枚]/;

export function redNoteKind(text: string): RedNoteKind {
  const t = normalizeRedText(text);
  if (COUNT_UNIT.test(t)) {
    return "count";
  }
  if (/^[0-9/日目自旦曰口]+$/.test(t) && /[0-9]/.test(t)) {
    return "day";
  }
  return "other";
}

/** 数字だけを順に並べたもの（「1日目/2日」→「12」）。数字が違えば別の意味なので、候補の条件に使う */
function digitSequence(text: string): string {
  return (normalizeRedText(text).match(/\d+/g) ?? []).join(",");
}

/** 読み取った数字から「n日目」「n日目/m日」の形を組み立てる（日日→日目 などの誤読の補正） */
function patternCorrections(text: string): string[] {
  const t = normalizeRedText(text);
  // 「1日2台」のように、日・目以外の語（台・件など）を含むものは「n日目」の誤読ではない
  if (redNoteKind(t) !== "day") {
    return [];
  }
  const nums = t.match(/\d{1,2}/g) ?? [];
  if (nums.length === 0) {
    return [];
  }
  const out: string[] = [];
  const [first, second] = nums;
  if (second && Number(second) >= Number(first)) {
    out.push(`${first}日目/${second}日`);
  }
  out.push(`${first}日目`);
  return out.filter(isValidRedText);
}

/** 過去の備考の行のうち、赤文字のメモの形のもの（辞書の元にする） */
export function extractRedNotes(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(normalizeRedText)
    .filter(isValidRedText);
}

/**
 * 赤文字のメモの候補：読み取りが「n日目/m日」の形に合わないときだけ、補正した形と既存の赤文字メモ（辞書）の近いもの。
 * 読み取りそのものは候補に含めない（入力欄に入っているため）。
 * 意味の違うもの（「1日2台」と「1日目/2日」、「1日目/2日」と「2日目/2日」）は候補にしない：
 * 種類（日目／数量）と数字の並びが読み取りと同じものだけを、辞書から候補にする。
 */
export function redNoteCandidates(
  raw: string,
  pool: string[],
  limit = 4,
  dictionary?: Pick<ScanDictionary, "usage" | "corrections">
): Candidate[] {
  const text = normalizeRedText(raw);
  if (!text) {
    return [];
  }
  if (isValidRedText(text)) {
    return []; // 「n日目/m日」の形に合っていれば補正の候補は出さない
  }
  const kind = redNoteKind(text);
  const digits = digitSequence(text);
  const sameMeaning = (value: string) => redNoteKind(value) === kind && digitSequence(value) === digits;

  const out: Candidate[] = [];
  // 過去に人が直した同じ読み間違い（完全に同じ読み取りのときだけ）
  if (dictionary) {
    for (const c of correctionCandidates(text, "redNotes", dictionary)) {
      if (sameMeaning(c.value)) {
        out.push(c);
      }
    }
  }
  for (const v of patternCorrections(text)) {
    out.push({ value: v, score: 0.9 });
  }
  for (const c of rankCandidates(text, pool, { limit: 6, minScore: 0.6, usage: dictionary?.usage?.redNotes })) {
    if (sameMeaning(c.value)) {
      out.push(c);
    }
  }
  const seen = new Set<string>([text]);
  return out.filter((c) => (seen.has(c.value) ? false : (seen.add(c.value), true))).slice(0, limit);
}
