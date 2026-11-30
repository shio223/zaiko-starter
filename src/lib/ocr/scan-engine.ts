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
import { cropGray, cropRgba, type Gray, type Rect, type Rgba } from "./image-ops";
import { CHARS_DATE, CHARS_RED, type RecResult } from "./ppocr-rec";
import { detectSlips } from "./slip-detect";
import { analyzeLayout, type SlipCells, type SlipLayout } from "./slip-layout";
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
  date: ParsedDate;
  requester: TextField;
  site: TextField;
  work: WorkFields;
  /** 赤文字（「3日目/3日」など）。無ければ null */
  red: ReadPart | null;
  /** 依頼者欄の括弧書き（現地作業 など。備考に回す） */
  requesterNotes: string[];
  /** 備考に入れる文字（赤文字 → 点検周期 → 補足） */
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

export type ScanResult = {
  slips: ScannedSlip[];
  /** 用紙の枠を検出できず、写真全体を1枚として扱った */
  detectionFallback: boolean;
  /** 用紙の見つけ方（罫線の格子／紙の色／写真全体） */
  detectionMethod: "grid" | "paper" | "whole";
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
): Promise<ReadPart[]> {
  const groups = segmentGroups(segmentSource, groupOptions).sort((a, b) => a.rect.x - b.rect.x);
  const parts: ReadPart[] = [];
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
      parts.push({ text: result.text, confidence: result.confidence });
    }
  }
  return parts;
}

/** 赤い画素がこれより少ないセルは「赤文字なし」とみなす（写真のノイズ対策） */
const MIN_RED_PIXELS = 120;

async function readRedText(reader: CellReader, red: Gray, redPixels: number): Promise<ReadPart | null> {
  if (redPixels < MIN_RED_PIXELS) {
    return null;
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
  return composeRedText(lineParts);
}

async function scanSlip(
  index: number,
  total: number,
  slipImage: Rgba,
  detectionFallback: boolean,
  options: ScanOptions
): Promise<ScannedSlip> {
  const started = performance.now();
  const { recognizer, dictionary, todayKey, onProgress } = options;
  const textRecognizer = options.textRecognizer ?? recognizer;
  const textEngine = options.textRecognizer ? "NDLOCR-Lite" : "PP-OCRv5";
  onProgress?.({ phase: "slip", slipIndex: index, slipTotal: total });
  await yieldToUi();

  const layout = analyzeLayout(slipImage);
  const warnings: string[] = [];
  if (!layout.fromLines) {
    warnings.push("罫線を検出できなかったため、標準の位置で項目を分けました。位置がずれていないか確認してください。");
  }
  if (detectionFallback) {
    warnings.push("用紙の枠を検出できなかったため、写真全体を1枚の用紙として読み取りました。");
  }

  const crops: DebugCrop[] | null = options.debug ? [] : null;
  const darkRatio: SlipDebug["darkRatio"] = {};
  const cellLayers = (rect: Rect) => separateLayers(cropRgba(layout.ocrImage, rect));

  // 日付：黒文字（日付に使う文字だけ許可）と赤文字（3日目/3日）を分けて読む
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
  const red = await readRedText(
    { recognizer, engine: "PP-OCRv5", field: "red", variant: VARIANT_RED, crops },
    dateLayers.red,
    dateLayers.redPixels
  );
  const date = parseDate(dateParts, todayKey);

  const readText = async (
    field: "requester" | "site" | "work",
    rect: Rect
  ): Promise<{ parts: ReadPart[]; blank: boolean }> => {
    const layers = cellLayers(rect);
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

  const requesterRead = await readText("requester", layout.cells.requester);
  const siteRead = await readText("site", layout.cells.site);
  const workRead = await readText("work", layout.cells.work);

  const { field: requester, bracketTexts } = parseRequester(
    requesterRead.parts,
    dictionary,
    requesterRead.blank
  );
  const site = parseSite(siteRead.parts, dictionary, siteRead.blank);
  const work = parseWork(workRead.parts, dictionary, workRead.blank);

  const notes = composeNotes({
    red: red?.text ?? "",
    cycle: work.cycle,
    supplement: work.supplement,
    extra: bracketTexts,
  });

  return {
    index,
    image: layout.image,
    cells: layout.cells,
    fromLines: layout.fromLines,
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

/** 写真（RGBA）から、写っている用紙をすべて読み取る */
export async function scanPhoto(photo: Rgba, options: ScanOptions): Promise<ScanResult> {
  options.onProgress?.({ phase: "detect" });
  await yieldToUi();
  const detected = detectSlips(photo);
  const slips: ScannedSlip[] = [];
  for (let i = 0; i < detected.slips.length; i += 1) {
    slips.push(
      await scanSlip(i, detected.slips.length, detected.slips[i].image, detected.fallback, options)
    );
  }
  return { slips, detectionFallback: detected.fallback, detectionMethod: detected.method };
}
