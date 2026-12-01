/**
 * 写真1枚から、用紙ごとに項目を読み取る。
 *
 *   写真 → 用紙の検出（複数枚）→ 傾き・ゆがみ補正 → 罫線で項目の枠に分割・罫線を消す
 *        → 黒文字と赤文字を分けて文字認識 → 項目への振り分け・辞書照合
 *
 * 文字認識は項目ごとにモデルを使い分ける（実測で精度が高かった組み合わせ）。
 * - 依頼者・出頭先・作業: NDLOCR-Lite（手書きに強い）。写真のままの明るさの画像を渡す
 * - 日付・赤文字: PP-OCRv5。使う文字を数字・年月日などに限定し、強調処理をした画像を渡す
 *
 * 検収印の欄は読み取らない。ブラウザ・Node のどちらでも動く純粋な処理
 * （文字認識モデルの読み込みは ppocr-browser.ts が担当）。
 */
import type { ScanDictionary } from "./candidates";
import {
  cropGroupImage,
  darkTextRatio,
  segmentGroups,
  segmentLines,
  separateLayers,
} from "./cell-image";
import { cropGray, cropRgba, type Gray, type Quad, type Rect, type Rgba } from "./image-ops";
import { CHARS_MODEL, isModelLike } from "./model-number";
import { CHARS_DATE, CHARS_RED, type RecResult } from "./ppocr-rec";
import {
  defaultQuad,
  detectGridSlips,
  detectPaperSlips,
  slipFromQuad,
  wholeImageSlip,
  type DetectedSlip,
} from "./slip-detect";
import {
  analyzeLayout,
  defaultLines,
  layoutFromLines,
  type LayoutLines,
  type SlipCells,
  type SlipLayout,
} from "./slip-layout";
import {
  composeNotes,
  composeRedText,
  parseDate,
  parseRequester,
  parseSite,
  parseWork,
  type ParsedDate,
  type ReadPart,
  type TextField,
  type WorkFields,
} from "./slip-parse";

/** 文字認識モデル（PP-OCRv5・NDLOCR-Lite 共通の使い方） */
export type TextRecognizer = {
  classesFor(chars: string): Set<number>;
  recognize(gray: Gray, allowed?: Set<number>): Promise<RecResult>;
};

export type DebugField = "date" | "red" | "requester" | "site" | "work";

/** 文字認識に渡した画像1枚ぶんの記録（開発用の確認画面で使う） */
export type DebugCrop = {
  field: DebugField;
  engine: string;
  /** 補正前（写真のままの明るさ）／補正後（明るさむら補正・コントラスト強調）／赤文字 */
  variant: string;
  /** 比較のためだけに読んだもの（結果には使っていない） */
  comparison: boolean;
  /** 認識モデルに実際に渡した画像 */
  image: Gray;
  text: string;
  confidence: number;
  /** ゴミとして捨てたら false */
  kept: boolean;
};

export type SlipDebug = {
  lines: SlipLayout["lines"];
  /** 罫線を消したあとの用紙画像（項目の切り出し元） */
  ocrImage: Rgba;
  /** 空欄判定に使った、暗い画素の割合 */
  darkRatio: Partial<Record<DebugField, number>>;
  crops: DebugCrop[];
};

export type ScannedSlip = {
  /** 写真の中での順番（上→下、左→右）。0 から */
  index: number;
  /** 傾きを補正した用紙の画像（cells はこの画像上の座標） */
  image: Rgba;
  cells: SlipCells;
  /** 罫線から項目の枠を決められたか */
  fromLines: boolean;
  /** 元の写真での用紙の四隅（左上・右上・右下・左下） */
  quad: Quad;
  /** 項目名（日付・依頼者・出頭先・作業）を読めて、枠の位置が正しいと確認できた（手動で指定した場合も true） */
  layoutVerified: boolean;
  /** 罫線の位置（用紙画像上の座標。手動で直すときの初期値） */
  lines: LayoutLines;
  /** 利用者が範囲を手動で指定した */
  manual: boolean;
  date: ParsedDate;
  requester: TextField;
  site: TextField;
  work: WorkFields;
  /** 赤文字（「3日目/3日」など）。無ければ null */
  red: ReadPart | null;
  /** 依頼者欄の括弧書き（現地作業 など。備考に回す） */
  requesterNotes: string[];
  /** 備考に入れる文字（点検周期 → 補足）。赤文字は red（赤文字のメモ）に分ける */
  notes: string;
  /** 画面に出す注意書き */
  warnings: string[];
  /** この用紙の読み取りにかかった時間（ミリ秒） */
  elapsedMs: number;
  /** options.debug のときだけ */
  debug?: SlipDebug;
};

export type ScanProgress = {
  phase: "detect" | "slip";
  slipIndex?: number;
  slipTotal?: number;
};

export type ScanOptions = {
  /** 日付・赤文字用（PP-OCRv5） */
  recognizer: TextRecognizer;
  /** 依頼者・出頭先・作業用（NDLOCR-Lite）。無ければ recognizer で読む */
  textRecognizer?: TextRecognizer;
  dictionary: ScanDictionary;
  /** 今日（YYYY-MM-DD, Asia/Tokyo） */
  todayKey: string;
  onProgress?: (progress: ScanProgress) => void;
  /** 認識に渡した画像などを結果に含める（開発用） */
  debug?: boolean;
};

/** 検証に通らず、読み取りを実行しなかった候補 */
export type RejectedCandidate = {
  source: "grid" | "paper" | "whole";
  quad: Quad;
  areaRatio: number;
  problems: string[];
};

export type ScanResult = {
  /** 検証に通った用紙。1枚もなければ空（自動では読み取れていない） */
  slips: ScannedSlip[];
  /** 用紙の見つけ方（罫線の格子／紙の色／写真全体）。見つからなければ none */
  detectionMethod: "grid" | "paper" | "whole" | "none";
  /** 検証に通らなかった候補（読み取りは実行していない） */
  rejected: RejectedCandidate[];
  /** 自動で用紙を確定できなかった（手動で範囲を指定する必要がある） */
  needsManual: boolean;
  /** 手動調整の初期位置（元の写真の座標）。有力な候補があればその四隅、なければ写真の周囲を除いた四角形 */
  suggestedQuad: Quad;
};

/** 画面を固めないよう、処理の合間に画面の更新へ処理を譲る */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * 文字ではないもの（罫線の名残・ゴミ・印）を落とす。
 * constrained = 使う文字を限定して読んだ（日付・赤文字）。限定していない読み取りは自信の低いものも捨てる。
 */
function isNoise(text: string, confidence: number, constrained: boolean): boolean {
  const t = text.trim();
  if (!t) {
    return true;
  }
  if (/^[—\-_.,'"`?|/\\~=・:;!]+$/.test(t)) {
    return true;
  }
  const chars = Array.from(t);
  if (chars.length === 1 && !/[\p{L}\p{Nd}]/u.test(t)) {
    return true;
  }
  if (!constrained && confidence < 0.45) {
    return true;
  }
  return chars.length <= 1 && confidence < 0.5;
}

const VARIANT_NATURAL = "補正前（写真のまま・赤を除去）";
const VARIANT_ENHANCED = "補正後（明るさむら補正・強調）";
const VARIANT_RED = "赤文字";

/** これより暗い画素が少ない欄は空欄とみなす（写真のままの明るさで判定） */
const BLANK_DARK_RATIO = 0.01;

type CellReader = {
  recognizer: TextRecognizer;
  engine: string;
  field: DebugField;
  /** 認識に渡す画像の種類（開発用の記録） */
  variant: string;
  crops: DebugCrop[] | null;
  /** 開発用：同じ位置を別の補正の画像でも読んで記録する（結果には使わない） */
  compare?: { source: Gray; variant: string };
};

/**
 * 欄の中の文字のかたまりを左から順に読む。
 * かたまりの位置は segmentSource（強調処理をした画像）で決め、認識には recognizeSource を渡す。
 */
async function readCell(
  reader: CellReader,
  segmentSource: Gray,
  recognizeSource: Gray,
  allowed?: Set<number>,
  groupOptions?: { gapRatio?: number; minInk?: number }
): Promise<GroupPart[]> {
  const groups = segmentGroups(segmentSource, groupOptions).sort((a, b) => a.rect.x - b.rect.x);
  const parts: GroupPart[] = [];
  for (const group of groups) {
    const crop = cropGroupImage(recognizeSource, group.rect);
    const result = await reader.recognizer.recognize(crop, allowed);
    await yieldToUi();
    const kept = !isNoise(result.text, result.confidence, Boolean(allowed));
    if (reader.crops) {
      reader.crops.push({
        field: reader.field,
        engine: reader.engine,
        variant: reader.variant,
        comparison: false,
        image: crop,
        text: result.text,
        confidence: result.confidence,
        kept,
      });
      if (reader.compare) {
        const other = cropGroupImage(reader.compare.source, group.rect);
        const alt = await reader.recognizer.recognize(other, allowed);
        reader.crops.push({
          field: reader.field,
          engine: reader.engine,
          variant: reader.compare.variant,
          comparison: true,
          image: other,
          text: alt.text,
          confidence: alt.confidence,
          kept: false,
        });
      }
    }
    if (kept) {
      parts.push({ text: result.text, confidence: result.confidence, rect: group.rect });
    }
  }
  return parts;
}

/** 読み取った1かたまりと、その欄の中での位置 */
type GroupPart = ReadPart & { rect: Rect };

/**
 * 型番らしいかたまりを、使う文字を英数字に限定した PP-OCRv5 でも読む（補正前・補正後の2通り）。
 * NDLOCR-Lite の読み取りと比べて、型番を確定するか候補にとどめるかを決める（slip-parse.ts）。
 */
async function readModelAlternatives(
  parts: GroupPart[],
  layers: { black: Gray; natural: Gray },
  recognizer: TextRecognizer,
  crops: DebugCrop[] | null
): Promise<ReadPart[]> {
  const allowed = recognizer.classesFor(CHARS_MODEL);
  const out: ReadPart[] = [];
  let found = false;
  for (const part of parts) {
    if (found || !isModelLike(part.text)) {
      out.push(part);
      continue;
    }
    found = true; // 型番は作業欄の最初の1つだけ
    const alts: ReadPart[] = [];
    for (const [source, variant] of [
      [layers.black, VARIANT_ENHANCED],
      [layers.natural, VARIANT_NATURAL],
    ] as const) {
      const crop = cropGroupImage(source, part.rect);
      const result = await recognizer.recognize(crop, allowed);
      await yieldToUi();
      const kept = !isNoise(result.text, result.confidence, true);
      crops?.push({
        field: "work",
        engine: "PP-OCRv5（型番・英数字のみ）",
        variant,
        comparison: false,
        image: crop,
        text: result.text,
        confidence: result.confidence,
        kept,
      });
      if (kept) {
        alts.push({ text: result.text, confidence: result.confidence });
      }
    }
    out.push({ ...part, alts });
  }
  return out;
}

/** 赤い画素がこれより少ないセルは「赤文字なし」とみなす（写真のノイズ対策） */
const MIN_RED_PIXELS = 120;

/** 赤文字の行ごとの読み取り（赤文字がなければ空） */
async function readRedLines(reader: CellReader, red: Gray, redPixels: number): Promise<ReadPart[]> {
  if (redPixels < MIN_RED_PIXELS) {
    return [];
  }
  const allowed = reader.recognizer.classesFor(CHARS_RED);
  const lines = segmentLines(red, { minInk: 30 });
  const lineParts: ReadPart[] = [];
  for (const rect of lines) {
    const lineImage = cropGray(red, rect);
    const parts = await readCell(reader, lineImage, lineImage, allowed, { gapRatio: 1.5, minInk: 20 });
    if (parts.length > 0) {
      lineParts.push({
        text: parts.map((p) => p.text).join(""),
        confidence: Math.min(...parts.map((p) => p.confidence)),
      });
    }
  }
  return lineParts;
}

/** 左端の項目名の列に書かれているはずの文字（日付 / 依頼者 / 出頭先 / 作業） */
const LABEL_WORDS = ["日付", "依頼者", "出頭先", "作業"];
const LABEL_CHARS = LABEL_WORDS.join("");

/**
 * 項目名の列を読んで、4行の位置が正しいかを確かめる。
 * 行ごとに、その行の項目名に含まれる文字が1つでも読めれば一致（一致した行の数を返す）。
 * 行がずれていれば（日付の行が依頼者の欄に入っているなど）一致しない。
 */
async function verifyLabels(layout: SlipLayout, recognizer: TextRecognizer): Promise<number> {
  const { rows, left, label } = layout.lines;
  const allowed = recognizer.classesFor(LABEL_CHARS);
  let matched = 0;
  for (let i = 0; i < 4; i += 1) {
    const x = Math.max(0, left + 3);
    const rect: Rect = {
      x,
      y: rows[i] + 3,
      w: Math.max(8, label - x - 3),
      h: Math.max(8, rows[i + 1] - rows[i] - 6),
    };
    if (rect.x + rect.w > layout.ocrImage.width || rect.y + rect.h > layout.ocrImage.height) {
      continue;
    }
    const layer = separateLayers(cropRgba(layout.ocrImage, rect)).black;
    const groups = segmentGroups(layer, { gapRatio: 1.2 }).sort((a, b) => a.rect.x - b.rect.x);
    let text = "";
    for (const group of groups) {
      const result = await recognizer.recognize(cropGroupImage(layer, group.rect), allowed);
      text += result.text;
      await yieldToUi();
    }
    if (Array.from(LABEL_WORDS[i]).some((c) => text.includes(c))) {
      matched += 1;
    }
  }
  return matched;
}

/** 項目名が2行以上読めれば、枠の位置は正しいと確認できたとみなす */
const MIN_LABEL_MATCHES = 2;

type Validation =
  | { ok: true; layout: SlipLayout; verified: boolean }
  | { ok: false; problems: string[] };

/**
 * 切り出した用紙画像が、本当に用紙（4行の表）かを検証し、配置を決める。
 * 行の選び方の候補を順に試し、構造の検査と項目名の確認の両方に通ったものを採用する。
 * 項目名が読めなくても、構造が非常に整っていれば（罫線が全幅に通り等間隔）採用するが、確認済みとはしない。
 */
async function validateSlip(slipImage: Rgba, recognizer: TextRecognizer): Promise<Validation> {
  let weak: SlipLayout | null = null;
  let problems: string[] = [];
  const first = analyzeLayout(slipImage, { rankIndex: 0 });
  const tries = Math.max(1, Math.min(first.alternatives, 3));
  for (let rank = 0; rank < tries; rank += 1) {
    const layout = rank === 0 ? first : analyzeLayout(slipImage, { rankIndex: rank });
    if (!layout.fromLines) {
      problems = layout.check.problems;
      break;
    }
    if (!layout.check.ok) {
      if (problems.length === 0) {
        problems = layout.check.problems;
      }
      continue;
    }
    const matched = await verifyLabels(layout, recognizer);
    if (matched >= MIN_LABEL_MATCHES) {
      return { ok: true, layout, verified: true };
    }
    if (!weak && layout.check.strong) {
      weak = layout;
    }
    problems = ["項目名（日付・依頼者・出頭先・作業）を確認できませんでした。"];
  }
  if (weak) {
    return { ok: true, layout: weak, verified: false };
  }
  return { ok: false, problems: problems.length ? problems : ["用紙の表（4行の罫線）を検出できませんでした。"] };
}

type SlipMeta = {
  quad: Quad;
  verified: boolean;
  manual: boolean;
  extraWarnings: string[];
};

/** 検証済みの配置から、項目ごとに文字を読み取る */
async function readLayout(
  index: number,
  total: number,
  layout: SlipLayout,
  meta: SlipMeta,
  options: ScanOptions
): Promise<ScannedSlip> {
  const started = performance.now();
  const { recognizer, dictionary, todayKey, onProgress } = options;
  const textRecognizer = options.textRecognizer ?? recognizer;
  const textEngine = options.textRecognizer ? "NDLOCR-Lite" : "PP-OCRv5";
  onProgress?.({ phase: "slip", slipIndex: index, slipTotal: total });
  await yieldToUi();

  const warnings: string[] = [...meta.extraWarnings];
  if (!layout.fromLines) {
    warnings.push("罫線を検出できなかったため、標準の位置で項目を分けました。位置がずれていないか確認してください。");
  }
  if (!meta.verified && !meta.manual) {
    warnings.push(
      "項目名（日付・依頼者・出頭先・作業）を確認できませんでした。枠の位置が合っているか、画像と見比べてください。"
    );
  }

  const crops: DebugCrop[] | null = options.debug ? [] : null;
  const darkRatio: SlipDebug["darkRatio"] = {};
  const cellLayers = (rect: Rect) => separateLayers(cropRgba(layout.ocrImage, rect));

  // 日付：黒文字（日付に使う文字だけ許可）
  const dateLayers = cellLayers(layout.cells.date);
  const dateParts = await readCell(
    {
      recognizer,
      engine: "PP-OCRv5",
      field: "date",
      variant: VARIANT_ENHANCED,
      crops,
      compare: { source: dateLayers.natural, variant: VARIANT_NATURAL },
    },
    dateLayers.black,
    dateLayers.black,
    recognizer.classesFor(CHARS_DATE)
  );
  const date = parseDate(dateParts, todayKey);

  const readText = async (
    field: "requester" | "site" | "work",
    layers: ReturnType<typeof separateLayers>
  ): Promise<{ parts: GroupPart[]; blank: boolean }> => {
    const ratio = darkTextRatio(layers.natural);
    darkRatio[field] = ratio;
    if (ratio < BLANK_DARK_RATIO) {
      return { parts: [], blank: true };
    }
    const useNatural = Boolean(options.textRecognizer);
    const parts = await readCell(
      {
        recognizer: textRecognizer,
        engine: textEngine,
        field,
        variant: useNatural ? VARIANT_NATURAL : VARIANT_ENHANCED,
        crops,
        compare: useNatural
          ? { source: layers.black, variant: VARIANT_ENHANCED }
          : { source: layers.natural, variant: VARIANT_NATURAL },
      },
      layers.black,
      useNatural ? layers.natural : layers.black
    );
    return { parts, blank: parts.length === 0 };
  };

  const requesterLayers = cellLayers(layout.cells.requester);
  const siteLayers = cellLayers(layout.cells.site);
  const workLayers = cellLayers(layout.cells.work);
  const requesterRead = await readText("requester", requesterLayers);
  const siteRead = await readText("site", siteLayers);
  const workRead = await readText("work", workLayers);
  const workParts = options.textRecognizer
    ? await readModelAlternatives(workRead.parts, workLayers, recognizer, crops)
    : workRead.parts;

  // 赤文字（3日目/3日 など）は、日付欄に限らずどの欄にあっても読む。黒文字の読み取りには赤を入れない
  const redLines: ReadPart[] = [];
  for (const [field, layers] of [
    ["date", dateLayers],
    ["requester", requesterLayers],
    ["site", siteLayers],
    ["work", workLayers],
  ] as const) {
    redLines.push(
      ...(await readRedLines(
        { recognizer, engine: "PP-OCRv5", field: "red", variant: `${VARIANT_RED}（${field}欄）`, crops },
        layers.red,
        layers.redPixels
      ))
    );
  }
  const red = composeRedText(redLines);

  const { field: requester, bracketTexts } = parseRequester(
    requesterRead.parts,
    dictionary,
    requesterRead.blank
  );
  const site = parseSite(siteRead.parts, dictionary, siteRead.blank);
  const work = parseWork(workParts, dictionary, workRead.blank);

  const notes = composeNotes({
    cycle: work.cycle,
    supplement: work.supplement,
    extra: bracketTexts,
    // 他の欄に入っている値は、備考へ重ねて入れない
    exclude: [requester.value, site.value, work.model.value, work.inspection.value],
  });

  return {
    index,
    image: layout.image,
    cells: layout.cells,
    fromLines: layout.fromLines,
    quad: meta.quad,
    layoutVerified: meta.verified || meta.manual,
    lines: layout.lines,
    manual: meta.manual,
    date,
    requester,
    site,
    work,
    red,
    requesterNotes: bracketTexts,
    notes,
    warnings,
    elapsedMs: Math.round(performance.now() - started),
    debug: crops
      ? { lines: layout.lines, ocrImage: layout.ocrImage, darkRatio, crops }
      : undefined,
  };
}

const MAX_CANDIDATES = 8;

/**
 * 写真（RGBA）から、写っている用紙をすべて読み取る。
 * 候補（罫線の格子 → 紙の色 → 写真全体の順）ごとに用紙の構造を検証し、通ったものだけ読み取る。
 * どの候補も通らなければ読み取りは行わず、needsManual を返す（手動で範囲を指定してもらう）。
 */
export async function scanPhoto(photo: Rgba, options: ScanOptions): Promise<ScanResult> {
  options.onProgress?.({ phase: "detect" });
  await yieldToUi();
  const checker = options.recognizer;
  const rejected: RejectedCandidate[] = [];
  const stages: { source: "grid" | "paper" | "whole"; find: () => DetectedSlip[] }[] = [
    { source: "grid", find: () => detectGridSlips(photo) },
    { source: "paper", find: () => detectPaperSlips(photo) },
    { source: "whole", find: () => [wholeImageSlip(photo)] },
  ];
  type Accepted = { slip: DetectedSlip; layout: SlipLayout; verified: boolean };
  let accepted: Accepted[] = [];
  let method: ScanResult["detectionMethod"] = "none";
  for (const stage of stages) {
    const candidates = stage.find().slice(0, MAX_CANDIDATES);
    const found: Accepted[] = [];
    for (const slip of candidates) {
      await yieldToUi();
      const v = await validateSlip(slip.image, checker);
      if (v.ok) {
        found.push({ slip, layout: v.layout, verified: v.verified });
      } else {
        rejected.push({ source: stage.source, quad: slip.quad, areaRatio: slip.areaRatio, problems: v.problems });
      }
    }
    if (found.length > 0) {
      accepted = found;
      method = stage.source;
      break;
    }
  }

  const slips: ScannedSlip[] = [];
  for (let i = 0; i < accepted.length; i += 1) {
    const { slip, layout, verified } = accepted[i];
    slips.push(
      await readLayout(i, accepted.length, layout, { quad: slip.quad, verified, manual: false, extraWarnings: [] }, options)
    );
  }
  const hint = rejected.find((r) => r.source !== "whole" && r.areaRatio >= 0.08);
  return {
    slips,
    detectionMethod: method,
    rejected,
    needsManual: slips.length === 0,
    suggestedQuad: hint ? hint.quad : defaultQuad(photo),
  };
}

/**
 * 利用者が指定した四隅（元の写真の座標）で用紙を切り出して読み取る。
 * 罫線を自動で検出できなくても、利用者の指定を優先して標準の位置で項目を分ける（警告つき）。
 */
export async function scanRegion(
  photo: Rgba,
  quad: Quad,
  options: ScanOptions,
  index = 0
): Promise<ScannedSlip> {
  const slip = slipFromQuad(photo, quad);
  const v = await validateSlip(slip.image, options.recognizer);
  if (v.ok) {
    return readLayout(
      index,
      1,
      v.layout,
      { quad: slip.quad, verified: v.verified, manual: true, extraWarnings: [] },
      options
    );
  }
  const layout = layoutFromLines(slip.image, defaultLines(slip.image.width, slip.image.height));
  return readLayout(
    index,
    1,
    { ...layout, fromLines: false },
    {
      quad: slip.quad,
      verified: false,
      manual: true,
      extraWarnings: [
        "指定された範囲から罫線を検出できなかったため、標準の位置で項目を分けました。「項目の位置を調整」で確認してください。",
      ],
    },
    options
  );
}

/** 利用者が直した罫線の位置で、用紙画像から項目を読み取り直す */
export async function scanWithLines(
  slipImage: Rgba,
  quad: Quad,
  lines: LayoutLines,
  options: ScanOptions,
  index = 0
): Promise<ScannedSlip> {
  const layout = layoutFromLines(slipImage, lines);
  return readLayout(index, 1, layout, { quad, verified: true, manual: true, extraWarnings: [] }, options);
}
