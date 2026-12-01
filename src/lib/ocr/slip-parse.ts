/**
 * 読み取った文字を、予定の項目（日付・依頼者・出頭先・機器型番・点検区分・備考）に振り分ける。
 * 画面（ブラウザ）にも Node の検証にも依存しない純粋な処理。
 */
import {
  rankFieldCandidates,
  type Candidate,
  type ScanDictionary,
} from "./candidates";
import { isModelLike, resolveModel } from "./model-number";
import { normalizeRedText } from "./red-note";
import { toDisplayText } from "./text-normalize";

/** 認識した1かたまり（横に並ぶ文字のまとまり） */
export type ReadPart = {
  text: string;
  /** 0〜1。ここより低いと「要確認」にする */
  confidence: number;
  /** 同じ場所を別の読み方（英数字に限定した PP-OCRv5 など）で読んだ結果 */
  alts?: ReadPart[];
};

/** この信頼度より低い読み取りは「要確認」として強調する */
export const LOW_CONFIDENCE = 0.85;

// ------------------------------------------------------------
// 日付
// ------------------------------------------------------------

export type ParsedDate = {
  /** YYYY-MM-DD（読み取れない・存在しない日付は空） */
  value: string;
  /** 用紙に年が書かれていなかったため、今日以降で最も近い年を補った */
  yearAssumed: boolean;
  /** 用紙に明記された年が今日より過去（勝手には変えない） */
  isPast: boolean;
  month: number | null;
  day: number | null;
  /** 用紙に書かれていた年（無ければ null） */
  writtenYear: number | null;
  confidence: number;
  raw: string;
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isRealDate(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toKey(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** 年が無いとき：今日以降で最も近い、その月日の年（2/29 は次のうるう年まで探す） */
export function completeYear(month: number, day: number, todayKey: string): number | null {
  const todayYear = Number(todayKey.slice(0, 4));
  for (let y = todayYear; y <= todayYear + 8; y += 1) {
    if (isRealDate(y, month, day) && toKey(y, month, day) >= todayKey) {
      return y;
    }
  }
  return null;
}

/**
 * 日付欄の読み取り文字（数字・年月日・/ だけを許した読み取り）から日付を決める。
 * 年が書かれていれば変更しない。年が無ければ今日以降で最も近い年を補う。
 */
export function parseDate(parts: ReadPart[], todayKey: string): ParsedDate {
  const raw = parts.map((p) => p.text).join(" ").trim();
  const confidence = parts.length ? Math.min(...parts.map((p) => p.confidence)) : 0;
  const empty: ParsedDate = {
    value: "",
    yearAssumed: false,
    isPast: false,
    month: null,
    day: null,
    writtenYear: null,
    confidence,
    raw,
  };
  const text = raw
    .normalize("NFKC")
    .replace(/[〜~]/g, "-")
    .replace(/\s+/g, "");
  if (!text) {
    return empty;
  }

  // 「2026年12月14日」「2026/12/14」「12月14日」「12/14」
  let year: number | null = null;
  let month: number | null = null;
  let day: number | null = null;

  const full = text.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  const md = text.match(/(\d{1,2})月(\d{1,2})/) ?? text.match(/(\d{1,2})[/／.](\d{1,2})/);
  if (full) {
    year = Number(full[1]);
    month = Number(full[2]);
    day = Number(full[3]);
  } else if (md) {
    month = Number(md[1]);
    day = Number(md[2]);
  } else {
    // 「12日14日」のように月が「日」と読まれたとき：数字が2つ並んでいれば 月・日 とみなす
    const runs = text.match(/\d{1,4}/g) ?? [];
    if (runs.length >= 2 && runs[runs.length - 2].length <= 2) {
      month = Number(runs[runs.length - 2]);
      day = Number(runs[runs.length - 1]);
    }
  }
  if (month === null || day === null || month < 1 || month > 12 || day < 1 || day > 31) {
    return { ...empty, month, day };
  }

  if (year !== null) {
    if (!isRealDate(year, month, day)) {
      return { ...empty, month, day, writtenYear: year };
    }
    const value = toKey(year, month, day);
    return {
      value,
      yearAssumed: false,
      isPast: value < todayKey,
      month,
      day,
      writtenYear: year,
      confidence,
      raw,
    };
  }

  const completed = completeYear(month, day, todayKey);
  if (completed === null) {
    return { ...empty, month, day };
  }
  return {
    value: toKey(completed, month, day),
    yearAssumed: true,
    isPast: false,
    month,
    day,
    writtenYear: null,
    confidence,
    raw,
  };
}

// ------------------------------------------------------------
// 文字欄（依頼者・出頭先）
// ------------------------------------------------------------

export type TextField = {
  value: string;
  confidence: number;
  /** 用紙に何も書かれていない */
  blank: boolean;
  candidates: Candidate[];
  /** 読み取った直後の文字（修正前） */
  rawText: string;
  /** 読み取りが割れていて値を確定しなかった（候補から選んでもらう） */
  uncertain?: boolean;
};

function isBracketPart(text: string): boolean {
  return /^[(（]/.test(text.trim());
}

function stripBrackets(text: string): string {
  return text.trim().replace(/^[(（]\s*/, "").replace(/\s*[)）]$/, "");
}

function buildTextField(
  parts: ReadPart[],
  dictionary: ScanDictionary,
  field: "customers" | "sites",
  blank: boolean
): { field: TextField; bracketTexts: string[] } {
  const bracketTexts: string[] = [];
  const main: ReadPart[] = [];
  for (const p of parts) {
    const text = toDisplayText(p.text);
    if (!text) {
      continue;
    }
    if (isBracketPart(text)) {
      bracketTexts.push(stripBrackets(text));
    } else {
      main.push({ text, confidence: p.confidence });
    }
  }
  const value = main.map((p) => p.text).join(" ");
  const confidence = main.length ? Math.min(...main.map((p) => p.confidence)) : 0;
  return {
    field: {
      value,
      confidence,
      blank: blank || !value,
      candidates: value ? rankFieldCandidates(value, field, dictionary) : [],
      rawText: value,
    },
    bracketTexts,
  };
}

/** 依頼者欄：「会社名 担当者様」までを依頼者に、（現地作業）などの括弧書きは備考に回す */
export function parseRequester(
  parts: ReadPart[],
  dictionary: ScanDictionary,
  blank: boolean
): { field: TextField; bracketTexts: string[] } {
  return buildTextField(parts, dictionary, "customers", blank);
}

/** 出頭先欄：括弧書き（(5号炉-No.1) など）も出頭先の一部としてそのまま残す */
export function parseSite(
  parts: ReadPart[],
  dictionary: ScanDictionary,
  blank: boolean
): TextField {
  const texts = parts.map((p) => ({ text: toDisplayText(p.text), confidence: p.confidence }));
  const kept = texts.filter((p) => p.text);
  const value = kept.map((p) => p.text).join(" ");
  const confidence = kept.length ? Math.min(...kept.map((p) => p.confidence)) : 0;
  // 候補の照合は括弧を除いた部分で行う
  const core = kept
    .filter((p) => !isBracketPart(p.text))
    .map((p) => p.text)
    .join(" ");
  return {
    value,
    confidence,
    blank: blank || !value,
    candidates: core ? rankFieldCandidates(core, "sites", dictionary) : [],
    rawText: value,
  };
}

// ------------------------------------------------------------
// 作業欄
// ------------------------------------------------------------

export type WorkFields = {
  model: TextField;
  inspection: TextField;
  /** 「3年」など点検周期 */
  cycle: string;
  /** 括弧書きなどの補足 */
  supplement: string[];
  /** どの項目にも当てはまらなかった読み取り文字 */
  unmatched: string[];
};

const INSPECTION_WORDS = [
  "オーバーホール",
  "中間",
  "整備",
  "洗浄",
  "点検",
  "修理",
  "分解",
  "交換",
  "清掃",
  "試運転",
];

const CYCLE_UNITS = "年|ヶ月|か月|カ月|ヵ月|ケ月|ヶ年";
const CYCLE_PATTERN = new RegExp(`^(\\d{1,2})\\s*(${CYCLE_UNITS})`);
/** 「2年整備」「3年点検」「6ヶ月点検」のように、周期と作業内容の語が一続きで書かれたもの */
const CYCLE_WITH_WORK_PATTERN = new RegExp(`^(\\d{1,2})\\s*(${CYCLE_UNITS})\\s*(${INSPECTION_WORDS.join("|")})`);

/** 型番らしい文字列か（英字と数字を含む、ローマ数字・ハイフンつき） */
export function looksLikeModel(text: string): boolean {
  const t = text.normalize("NFKC").replace(/\s+/g, "");
  return /[A-Za-z]/.test(t) && /[0-9]/.test(t) && t.length >= 4 && /^[A-Za-z0-9\-‐−ー.()/]+$/.test(t);
}

/**
 * 作業欄を、型番・作業内容・点検周期・補足に分ける。
 * 型番 → 機器名・型番 / 作業内容 → 点検区分 / 点検周期と補足 → 備考
 */
export function parseWork(
  parts: ReadPart[],
  dictionary: ScanDictionary,
  blank: boolean
): WorkFields {
  let model: ReadPart | null = null;
  let inspection: ReadPart | null = null;
  let cycle = "";
  const supplement: string[] = [];
  const unmatched: string[] = [];

  for (const part of parts) {
    const text = toDisplayText(part.text);
    if (!text) {
      continue;
    }
    // 型番（Ⅱ・Ⅲ などのローマ数字を含む場合は NFKC で I に展開して判定する）。
    // 英数字に限定した読み取り（alts）が型番らしい場合も型番として扱う
    if (
      !model &&
      (looksLikeModel(text) || (isModelLike(text) && (part.alts ?? []).some((a) => looksLikeModel(a.text))))
    ) {
      model = { text, confidence: part.confidence, alts: part.alts };
      continue;
    }
    // 「2年整備」のように周期と作業内容が一続きのものは、分けずに作業内容（点検区分）にする。
    // 周期だけ（「3年」「3年(括弧書き)」）や、別々の行に書かれた周期と作業内容は、これまでどおり。
    const combined: RegExpMatchArray | null = inspection
      ? null
      : text.normalize("NFKC").match(CYCLE_WITH_WORK_PATTERN);
    if (combined) {
      const unit: string = combined[2] === "ヶ年" ? "年" : combined[2];
      inspection = { text: `${combined[1]}${unit}${combined[3]}`, confidence: part.confidence };
      const after = text.normalize("NFKC").slice(combined[0].length).trim();
      if (after) {
        supplement.push(stripBrackets(toDisplayText(after)));
      }
      continue;
    }
    // 点検周期（3年・6ヶ月）と、その後ろの括弧書き
    const cycleMatch = text.normalize("NFKC").match(CYCLE_PATTERN);
    if (cycleMatch) {
      if (!cycle) {
        cycle = `${cycleMatch[1]}${cycleMatch[2] === "ヶ年" ? "年" : cycleMatch[2]}`;
      }
      const rest = text
        .normalize("NFKC")
        .slice(cycleMatch[0].length)
        .trim();
      if (rest) {
        supplement.push(stripBrackets(toDisplayText(rest)));
      }
      continue;
    }
    // 括弧書きは補足
    if (isBracketPart(text)) {
      supplement.push(stripBrackets(text));
      continue;
    }
    // 作業内容（中間・整備・洗浄 など）
    const word = INSPECTION_WORDS.find((w) => text.includes(w));
    if (word && !inspection) {
      inspection = { text: text === word ? word : text, confidence: part.confidence };
      continue;
    }
    unmatched.push(text);
  }

  const resolved = model
    ? resolveModel({ text: model.text, confidence: model.confidence }, model.alts ?? [], dictionary.models, dictionary)
    : null;
  const modelField: TextField = resolved
    ? {
        value: resolved.value,
        confidence: resolved.confidence,
        blank: false,
        candidates: resolved.candidates,
        rawText: resolved.rawText,
        uncertain: resolved.uncertain,
      }
    : { value: "", confidence: 0, blank: true, candidates: [], rawText: "" };

  let inspectionText = inspection?.text ?? "";
  let inspectionConfidence = inspection?.confidence ?? 0;
  let inspectionCandidates: Candidate[] = [];
  if (!inspectionText && unmatched.length > 0) {
    // 読み取れた字が語に似ていれば候補にする。似ていない場合は値を空にして人が選ぶ
    const guess = unmatched.join("");
    inspectionCandidates = rankFieldCandidates(guess, "inspections", dictionary, { limit: 4, minScore: 0.5 });
  } else if (inspectionText) {
    inspectionCandidates = rankFieldCandidates(inspectionText, "inspections", dictionary, { limit: 4 });
  }
  if (inspectionText && inspectionConfidence <= 0) {
    inspectionConfidence = 0.5;
  }
  const inspectionField: TextField = {
    value: inspectionText,
    confidence: inspectionConfidence,
    blank: blank || (!inspectionText && unmatched.length === 0),
    candidates: inspectionCandidates,
    rawText: inspectionText || unmatched.join(" "),
  };
  inspectionText = inspectionField.value;

  return {
    model: modelField,
    inspection: inspectionField,
    cycle,
    supplement,
    unmatched,
  };
}

// ------------------------------------------------------------
// 赤文字
// ------------------------------------------------------------

/** 赤文字の行（上から順）を「3日目/3日」の形にまとめる */
export function composeRedText(lines: ReadPart[]): ReadPart | null {
  const texts = lines.map((l) => normalizeRedText(l.text)).filter(Boolean);
  if (texts.length === 0) {
    return null;
  }
  const confidence = Math.min(...lines.map((l) => l.confidence));
  // 「3日目」と「3日」が上下に並ぶとき → 「3日目/3日」
  let text = texts.join("/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
  text = text.replace(/日目日/g, "日目");
  return { text, confidence };
}

// ------------------------------------------------------------
// 備考
// ------------------------------------------------------------

/** 備考欄に入れる文字：点検周期 → 補足 の順（赤文字のメモは別の欄） */
export function composeNotes(input: {
  cycle: string;
  supplement: string[];
  extra: string[];
  /** 既に他の欄（依頼者・出頭先・機器型番・作業内容）に入っている値。同じ行は備考へ重ねて入れない */
  exclude?: string[];
}): string {
  const same = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");
  const excluded = new Set((input.exclude ?? []).map(same).filter(Boolean));
  const lines: string[] = [];
  if (input.cycle) {
    lines.push(`点検周期：${input.cycle}`);
  }
  const seen = new Set<string>(lines.map(same));
  for (const s of [...input.supplement, ...input.extra]) {
    const key = same(s);
    if (key && !excluded.has(key) && !seen.has(key)) {
      seen.add(key);
      lines.push(s);
    }
  }
  return lines.join("\n");
}
