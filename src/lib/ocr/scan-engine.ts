/**
 * 写真1枚から、用紙ごとに項目を読み取る。
 *
 *   写真 → 用紙の検出（複数枚）→ 傾き・ゆがみ補正 → 罫線で項目の枠に分割
 *        → 黒文字と赤文字を分けて文字認識 → 項目への振り分け・辞書照合
 *
 * 検収印の欄は読み取らない。ブラウザ・Node のどちらでも動く純粋な処理
 * （文字認識モデルの読み込みは ppocr-browser.ts が担当）。
 */
import type { ScanDictionary } from "./candidates";
import {
  cropGroupImage,
  inkRatio,
  segmentGroups,
  segmentLines,
  separateLayers,
} from "./cell-image";
import { cropGray, cropRgba, type Gray, type Rect, type Rgba } from "./image-ops";
import { CHARS_DATE, CHARS_RED, type PpocrRecognizer } from "./ppocr-rec";
import { detectSlips } from "./slip-detect";
import { analyzeLayout, type SlipCells } from "./slip-layout";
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
};

export type ScanProgress = {
  phase: "detect" | "slip";
  slipIndex?: number;
  slipTotal?: number;
};

export type ScanOptions = {
  recognizer: PpocrRecognizer;
  dictionary: ScanDictionary;
  /** 今日（YYYY-MM-DD, Asia/Tokyo） */
  todayKey: string;
  onProgress?: (progress: ScanProgress) => void;
};

export type ScanResult = {
  slips: ScannedSlip[];
  /** 用紙の枠を検出できず、写真全体を1枚として扱った */
  detectionFallback: boolean;
};

/** 画面を固めないよう、処理の合間に画面の更新へ処理を譲る */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 文字ではないもの（罫線の名残・ゴミ）を落とす */
function isNoise(text: string, confidence: number): boolean {
  const t = text.trim();
  if (!t) {
    return true;
  }
  if (/^[—\-_.,'"`?|/\\~=・:;!]+$/.test(t)) {
    return true;
  }
  return Array.from(t).length <= 1 && confidence < 0.5;
}

async function readCell(
  recognizer: PpocrRecognizer,
  layer: Gray,
  allowed?: Set<number>,
  groupOptions?: { gapRatio?: number; minInk?: number }
): Promise<ReadPart[]> {
  const groups = segmentGroups(layer, groupOptions).sort((a, b) => a.rect.x - b.rect.x);
  const parts: ReadPart[] = [];
  for (const group of groups) {
    const crop = cropGroupImage(layer, group.rect);
    const result = await recognizer.recognize(crop, allowed);
    await yieldToUi();
    if (!isNoise(result.text, result.confidence)) {
      parts.push({ text: result.text, confidence: result.confidence });
    }
  }
  return parts;
}

/** 赤い画素がこれより少ないセルは「赤文字なし」とみなす（写真のノイズ対策） */
const MIN_RED_PIXELS = 120;

async function readRedText(
  recognizer: PpocrRecognizer,
  red: Gray,
  redPixels: number
): Promise<ReadPart | null> {
  if (redPixels < MIN_RED_PIXELS) {
    return null;
  }
  const allowed = recognizer.classesFor(CHARS_RED);
  const lines = segmentLines(red, { minInk: 30 });
  const lineParts: ReadPart[] = [];
  for (const rect of lines) {
    const lineImage = cropGray(red, rect);
    const parts = await readCell(recognizer, lineImage, allowed, { gapRatio: 1.5, minInk: 20 });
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

  const cellLayers = (rect: Rect) => separateLayers(cropRgba(layout.image, rect));

  // 日付：黒文字（日付に使う文字だけ許可）と赤文字（3日目/3日）を分けて読む
  const dateLayers = cellLayers(layout.cells.date);
  const dateParts = await readCell(
    recognizer,
    dateLayers.black,
    recognizer.classesFor(CHARS_DATE)
  );
  const red = await readRedText(recognizer, dateLayers.red, dateLayers.redPixels);
  const date = parseDate(dateParts, todayKey);
  const readText = async (rect: Rect): Promise<{ parts: ReadPart[]; blank: boolean }> => {
    const layers = cellLayers(rect);
    const blank = inkRatio(layers.black) < 0.003;
    if (blank) {
      return { parts: [], blank: true };
    }
    const parts = await readCell(recognizer, layers.black);
    return { parts, blank: parts.length === 0 };
  };

  const requesterRead = await readText(layout.cells.requester);
  const siteRead = await readText(layout.cells.site);
  const workRead = await readText(layout.cells.work);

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
  return { slips, detectionFallback: detected.fallback };
}
