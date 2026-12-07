/**
 * 紙スキャン OCR の生テキスト → 予定項目への分類
 *
 * ルールは実際の紙の読み取り結果を見ながら調整しやすいよう、
 * このファイルに集約している（有料APIは使わない）。
 */
import type { ScheduleMember } from "@/lib/types/schedule";
import { isValidDateKey } from "@/lib/utils/schedule-date";

/** 予定登録フォームへ渡す OCR 下書き */
export type ScheduleOcrDraft = {
  schedule_date: string;
  customer_name: string;
  site_name: string;
  /** 作業内容・機器名・型番（既存 DB の equipment_name に対応） */
  equipment_name: string;
  inspection_type: string;
  member_ids: string[];
  /** HH:MM。読み取れなければ空文字 */
  start_time: string;
  /** HH:MM。読み取れなければ空文字 */
  end_time: string;
  notes: string;
  /** 年を月間予定の表示年から補完した */
  dateYearAssumed: boolean;
  /** 日付が読み取れなかった・複数候補で決められなかった */
  dateMissing: boolean;
  /** 各項目の補足（空欄理由・補完の説明） */
  fieldNotes: Partial<
    Record<
      | "schedule_date"
      | "customer_name"
      | "site_name"
      | "equipment_name"
      | "inspection_type"
      | "member_ids"
      | "start_time"
      | "end_time"
      | "notes",
      string
    >
  >;
  /** 略記が複数人に当たるなど、人が選ぶ必要がある候補 */
  memberAmbiguities: { token: string; candidates: ScheduleMember[] }[];
  raw_text: string;
};

type FieldKey =
  | "date"
  | "customer"
  | "site"
  | "equipment"
  | "inspection"
  | "members"
  | "work"
  | "start_time"
  | "end_time"
  | "notes";

type ParsedSections = Partial<Record<FieldKey, string>>;

/**
 * 項目名は文字間スペースを許容（依 頼 者）。
 * 会社名などの意味ある空白は値側で残すため、ここではラベル検出だけ緩くする。
 */
const FIELD_LABEL_RULES: { key: FieldKey; label: RegExp }[] = [
  { key: "date", label: /^(?:日\s*付|予\s*定\s*日|作\s*業\s*日|実\s*施\s*日)/ },
  { key: "customer", label: /^(?:依\s*頼\s*者)/ },
  { key: "site", label: /^(?:出\s*頭\s*先|現\s*場\s*名?|訪\s*問\s*先)/ },
  { key: "work", label: /^(?:作\s*業)(?!\s*日)/ },
  { key: "equipment", label: /^(?:機\s*器\s*名|機\s*器\s*型\s*番|機\s*器|型\s*番)/ },
  {
    key: "inspection",
    label: /^(?:点\s*検\s*区\s*分|点\s*検\s*の?\s*種\s*類|点\s*検)/,
  },
  { key: "members", label: /^(?:担\s*当\s*者|作\s*業\s*者|要\s*員)/ },
  {
    key: "start_time",
    label: /^(?:開\s*始\s*時\s*刻|開\s*始\s*時\s*間|始\s*業|開\s*始)/,
  },
  {
    key: "end_time",
    label: /^(?:終\s*了\s*時\s*刻|終\s*了\s*時\s*間|終\s*業|終\s*了)/,
  },
  { key: "notes", label: /^(?:備\s*考|メ\s*モ|特\s*記(?:\s*事\s*項)?)/ },
];
/** 共通のゆれだけ整える（改行・会社名の空白は消さない） */
export function normalizeOcrTextForParsing(text: string): string {
  return text
    .replace(/\u3000/g, " ")
    .replace(/[：﹕]/g, ":")
    .replace(/[／⁄]/g, "/")
    .replace(/[－―−]/g, "-")
    .replace(/[．･]/g, ".")
    // 全角英数字 → 半角
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    )
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

/** 日付解析用に、和暦・年月日まわりの不要スペースだけ詰める */
function normalizeDateFragment(text: string): string {
  return normalizeOcrTextForParsing(text)
    .replace(/令\s*和/g, "令和")
    .replace(/([元\d])\s*年/g, "$1年")
    .replace(/年\s*(\d)/g, "年$1")
    .replace(/(\d)\s*月/g, "$1月")
    .replace(/月\s*(\d)/g, "月$1")
    .replace(/(\d)\s*日/g, "$1日")
    .replace(/(\d)\s*[\/\-.]\s*(\d)/g, "$1/$2")
    .replace(/R\s*(\d)/gi, "R$1");
}

function stripLabelPrefix(line: string, key: FieldKey): string {
  const rule = FIELD_LABEL_RULES.find((r) => r.key === key);
  if (!rule) {
    return line.trim();
  }
  return line
    .replace(rule.label, "")
    .replace(/^[:\s]+/, "")
    .trim();
}

function detectLabel(line: string): FieldKey | null {
  const compacted = line.replace(/\s+/g, "");
  for (const rule of FIELD_LABEL_RULES) {
    if (rule.label.test(line) || rule.label.test(compacted)) {
      return rule.key;
    }
  }
  return null;
}

/** ラベル行で区切って各項目の本文を集める */
export function extractLabeledSections(rawText: string): ParsedSections {
  const normalized = normalizeOcrTextForParsing(rawText);
  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const sections: ParsedSections = {};
  let current: FieldKey | null = null;

  for (const line of lines) {
    const label = detectLabel(line);
    if (label) {
      current = label;
      const rest = stripLabelPrefix(line, label);
      if (rest) {
        sections[current] = sections[current]
          ? `${sections[current]}\n${rest}`
          : rest;
      } else if (!sections[current]) {
        sections[current] = "";
      }
      continue;
    }
    if (current) {
      sections[current] = sections[current]
        ? `${sections[current]}\n${line}`
        : line;
    }
  }

  return sections;
}

function toValidDateKey(year: number, month: number, day: number): string | null {
  const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidDateKey(key) ? key : null;
}

/** 令和 N 年 → 西暦（令和元年 = 2019） */
function reiwaToWestern(reiwaYear: number): number {
  return 2018 + reiwaYear;
}

type DateParseResult = {
  date: string | null;
  yearAssumed: boolean;
  ambiguous: boolean;
};

/**
 * 日付文字列を YYYY-MM-DD へ。
 * defaultYear は「11月24日」など年なしのときの補完候補（月間予定の年）。
 */
export function parseScheduleDateText(
  text: string,
  defaultYear?: number
): DateParseResult {
  const normalized = normalizeDateFragment(text);
  const candidates: { date: string; yearAssumed: boolean }[] = [];

  const push = (year: number, month: number, day: number, yearAssumed: boolean) => {
    const key = toValidDateKey(year, month, day);
    if (key && !candidates.some((c) => c.date === key)) {
      candidates.push({ date: key, yearAssumed });
    }
  };

  // 2026/11/24, 2026-11-24, 2026.11.24
  for (const match of normalized.matchAll(
    /(?:^|[^\d])((?:19|20)\d{2})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})(?:日)?/g
  )) {
    push(Number(match[1]), Number(match[2]), Number(match[3]), false);
  }

  // 令和8年11月24日 / 令和元年11月24日
  for (const match of normalized.matchAll(
    /令和\s*(元|\d+)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/g
  )) {
    const reiwa = match[1] === "元" ? 1 : Number(match[1]);
    push(reiwaToWestern(reiwa), Number(match[2]), Number(match[3]), false);
  }

  // R8.11.24 / R8/11/24
  for (const match of normalized.matchAll(
    /R\s*(\d+)\s*[./\-]\s*(\d{1,2})\s*[./\-]\s*(\d{1,2})/gi
  )) {
    push(reiwaToWestern(Number(match[1])), Number(match[2]), Number(match[3]), false);
  }

  // 11月24日（年なし）
  for (const match of normalized.matchAll(
    /(?:^|[^\d令和R])(\d{1,2})\s*月\s*(\d{1,2})\s*日/g
  )) {
    if (defaultYear) {
      push(defaultYear, Number(match[1]), Number(match[2]), true);
    }
  }

  // 11/24（年なし・前後が西暦年でない）
  for (const match of normalized.matchAll(/(?:^|[^\d])(\d{1,2})\s*[\/\.]\s*(\d{1,2})(?!\d)/g)) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && defaultYear) {
      // 直前が西暦年っぽい場合は上のパターンで取れている想定
      push(defaultYear, month, day, true);
    }
  }

  if (candidates.length === 0) {
    return { date: null, yearAssumed: false, ambiguous: false };
  }
  if (candidates.length > 1) {
    // 年補完なしの候補だけに絞れるならそれを採用
    const exact = candidates.filter((c) => !c.yearAssumed);
    if (exact.length === 1) {
      return { date: exact[0].date, yearAssumed: false, ambiguous: false };
    }
    if (exact.length === 0 && new Set(candidates.map((c) => c.date)).size === 1) {
      return { date: candidates[0].date, yearAssumed: true, ambiguous: false };
    }
    return { date: null, yearAssumed: false, ambiguous: true };
  }
  return {
    date: candidates[0].date,
    yearAssumed: candidates[0].yearAssumed,
    ambiguous: false,
  };
}

export function parseInspectionTypeText(text: string): string {
  const normalized = normalizeOcrTextForParsing(text);
  // 「令和8年」などを点検区分と誤認しない
  const withoutEra = normalized
    .replace(/令和\s*(元|\d+)\s*年/g, " ")
    .replace(/R\s*\d+\s*[./\-]/gi, " ");

  const match = withoutEra.match(/([123１２３])\s*年(?:\s*点検)?/);
  if (!match) {
    return "";
  }
  const digit = match[1].replace(/[１-３]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  return `${digit}年点検`;
}

function firstMeaningfulLine(text: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  );
}

/**
 * 時刻欄から HH:MM のみを取り出す。
 * 曖昧な数字列や推測はせず、明確な時刻表記だけ採用する。
 */
export function parseScheduleTimeText(text: string): string {
  const normalized = normalizeOcrTextForParsing(text);
  const match = normalized.match(
    /(?:^|[^\d])(\d{1,2})\s*[:：時]\s*(\d{2})(?:\s*分)?(?:\s|$|[^\d])/
  );
  if (!match) {
    return "";
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    return "";
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
/** 担当者欄テキストから社員を判定（名前固定なし・有効マスタのみ） */
export function matchMembersFromOcrText(
  sectionText: string,
  members: ScheduleMember[]
): {
  memberIds: string[];
  ambiguities: { token: string; candidates: ScheduleMember[] }[];
  note: string;
} {
  // 社員マスタの有効メンバー全員を照合対象にする（固定リストなし）
  const active = members.filter((m) => m.is_active);
  if (active.length === 0 || !sectionText.trim()) {
    return {
      memberIds: [],
      ambiguities: [],
      note: "読み取りできませんでした",
    };
  }

  const normalized = normalizeOcrTextForParsing(sectionText);
  const selected = new Set<string>();
  const ambiguities: { token: string; candidates: ScheduleMember[] }[] = [];

  // 長い名前から照合（「山田太郎」が「山田」より先、など）
  const byNameLength = [...active].sort((a, b) => b.name.length - a.name.length);
  let remaining = normalized;

  for (const member of byNameLength) {
    if (!member.name) {
      continue;
    }
    if (remaining.includes(member.name)) {
      selected.add(member.id);
      remaining = remaining.split(member.name).join(" ");
    }
  }

  // 残りの1文字トークンを略記として扱う
  const tokens = remaining
    .split(/[\s、,，・/|]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const token of tokens) {
    if (token.length !== 1) {
      continue;
    }
    // 数字・記号のみは無視
    if (!/[\u3040-\u30ff\u3400-\u9fff]/.test(token)) {
      continue;
    }
    const candidates = active.filter((m) => m.name.startsWith(token));
    if (candidates.length === 1) {
      selected.add(candidates[0].id);
    } else if (candidates.length > 1) {
      ambiguities.push({ token, candidates });
    }
  }

  // トークン化で拾えなかった場合、連続する1文字漢字も見る（「松内山」）
  if (selected.size === 0 && ambiguities.length === 0) {
    const chars = [...remaining.replace(/\s+/g, "")].filter((ch) =>
      /[\u3400-\u9fff]/.test(ch)
    );
    for (const ch of chars) {
      const candidates = active.filter((m) => m.name.startsWith(ch));
      if (candidates.length === 1) {
        selected.add(candidates[0].id);
      } else if (candidates.length > 1) {
        if (!ambiguities.some((a) => a.token === ch)) {
          ambiguities.push({ token: ch, candidates });
        }
      }
    }
  }

  let note = "";
  if (selected.size === 0 && ambiguities.length === 0) {
    note = "読み取りできませんでした";
  } else if (ambiguities.length > 0) {
    note = "複数の候補があるため、人が選択してください";
  }

  return {
    memberIds: [...selected],
    ambiguities,
    note,
  };
}

export type ParseScheduleOcrOptions = {
  /** 年なし日付の補完に使う年（月間予定の表示年） */
  defaultYear?: number;
  members: ScheduleMember[];
};

/** OCR 生テキストを予定項目へ分類する */
export function parseScheduleOcrText(
  rawText: string,
  options: ParseScheduleOcrOptions
): ScheduleOcrDraft {
  const sections = extractLabeledSections(rawText);
  const fieldNotes: ScheduleOcrDraft["fieldNotes"] = {};

  // --- 日付（日付欄を優先。なければ全体から探す） ---
  const dateSource = sections.date?.trim() || rawText;
  const dateResult = parseScheduleDateText(dateSource, options.defaultYear);
  let schedule_date = "";
  let dateYearAssumed = false;
  let dateMissing = false;

  if (dateResult.ambiguous) {
    dateMissing = true;
    fieldNotes.schedule_date = "日付が複数見つかり、特定できませんでした";
  } else if (!dateResult.date) {
    dateMissing = true;
    fieldNotes.schedule_date = "読み取りできませんでした";
  } else {
    schedule_date = dateResult.date;
    dateYearAssumed = dateResult.yearAssumed;
    if (dateYearAssumed) {
      fieldNotes.schedule_date = `年の記載がなかったため、表示中の月間予定の年（${options.defaultYear}年）を補完しました。確認してください`;
    }
  }

  // --- 依頼者 / 出頭先 ---
  const customer_name = firstMeaningfulLine(sections.customer ?? "");
  const site_name = firstMeaningfulLine(sections.site ?? "");
  if (!customer_name) {
    fieldNotes.customer_name = "読み取りできませんでした";
  }
  if (!site_name) {
    fieldNotes.site_name = "読み取りできませんでした";
  }

  // --- 作業・機器 ---
  const equipmentParts = [sections.equipment, sections.work]
    .map((v) => (v ?? "").trim())
    .filter(Boolean);
  const equipment_name = equipmentParts.join(" ").trim();
  if (!equipment_name) {
    fieldNotes.equipment_name = "読み取りできませんでした";
  }

  // --- 点検区分（点検欄を優先。なければ作業欄も見る。日付欄は使わない） ---
  const inspectionSource = [sections.inspection, sections.work, sections.equipment]
    .filter(Boolean)
    .join("\n");
  const inspection_type = parseInspectionTypeText(inspectionSource);
  if (!inspection_type) {
    fieldNotes.inspection_type = "読み取りできませんでした";
  }

  // --- 担当者（担当者欄のみ。会社名など他欄は見ない） ---
  const memberResult = matchMembersFromOcrText(
    sections.members ?? "",
    options.members
  );
  if (memberResult.note) {
    fieldNotes.member_ids = memberResult.note;
  }

  // --- 開始・終了時刻（ラベル付き欄のみ。推測しない） ---
  const start_time = parseScheduleTimeText(sections.start_time ?? "");
  const end_time = parseScheduleTimeText(sections.end_time ?? "");
  if (!start_time) {
    fieldNotes.start_time = "読み取りできませんでした";
  }
  if (!end_time) {
    fieldNotes.end_time = "読み取りできませんでした";
  }

  // --- 備考（ラベル付き欄のみ） ---
  const notes = (sections.notes ?? "").trim();
  if (!notes) {
    fieldNotes.notes = "読み取りできませんでした";
  }

  return {
    schedule_date,
    customer_name,
    site_name,
    equipment_name,
    inspection_type,
    member_ids: memberResult.memberIds,
    start_time,
    end_time,
    notes,
    dateYearAssumed,
    dateMissing,
    fieldNotes,
    memberAmbiguities: memberResult.ambiguities,
    raw_text: rawText,
  };
}
