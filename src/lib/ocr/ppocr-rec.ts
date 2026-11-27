/**
 * PaddleOCR（PP-OCRv5）の文字認識モデル（ONNX）を onnxruntime で動かす。
 * ブラウザ（onnxruntime-web）と Node（onnxruntime-node）で同じコードを使うため、
 * onnxruntime 本体は外から渡す。
 */
import { resizeGray, type Gray } from "./image-ops";

/** onnxruntime のうち、このモジュールが使う部分だけの型 */
export type OrtTensorCtor = new (
  type: "float32",
  data: Float32Array,
  dims: readonly number[]
) => unknown;

export type OrtSessionLike = {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<
    Record<string, { data: Float32Array | ArrayLike<number>; dims: readonly number[] }>
  >;
};

export type OrtLike = {
  Tensor: OrtTensorCtor;
};

export type RecChar = { char: string; prob: number };

export type RecResult = {
  text: string;
  /** 文字ごとの確信度の平均（0〜1）。文字が無いときは 0 */
  confidence: number;
  /** 最も低い文字の確信度（0〜1） */
  minConfidence: number;
  chars: RecChar[];
};

/** 認識用の高さ（PP-OCRv5 の標準） */
const REC_HEIGHT = 48;
/** 標準の最小の横幅（短い文字列は右側を灰色で埋める：モデルの学習時と同じ） */
const REC_MIN_WIDTH = 320;
const REC_MAX_WIDTH = 3200;

export class PpocrRecognizer {
  private readonly ort: OrtLike;
  private readonly session: OrtSessionLike;
  /** 0 = ブランク、1..N = 文字辞書、N+1 = 空白 */
  private readonly charset: string[];

  constructor(ort: OrtLike, session: OrtSessionLike, dictionary: string[]) {
    this.ort = ort;
    this.session = session;
    this.charset = ["", ...dictionary, " "];
  }

  /** 辞書の文字から、その文字に対応するクラス番号の集合を作る */
  classesFor(chars: string): Set<number> {
    const allowed = new Set<number>();
    const wanted = new Set(Array.from(chars));
    this.charset.forEach((c, index) => {
      if (index > 0 && wanted.has(c)) {
        allowed.add(index);
      }
    });
    return allowed;
  }

  private buildInput(gray: Gray): { data: Float32Array; width: number } {
    const ratio = gray.width / Math.max(gray.height, 1);
    const contentWidth = Math.min(REC_MAX_WIDTH, Math.max(8, Math.ceil(REC_HEIGHT * ratio)));
    const width = Math.max(REC_MIN_WIDTH, contentWidth);
    const resized = resizeGray(gray, contentWidth, REC_HEIGHT);
    const plane = REC_HEIGHT * width;
    const data = new Float32Array(3 * plane);
    // 画像の右側の余白は正規化後 0（= 中間の灰色）
    for (let y = 0; y < REC_HEIGHT; y += 1) {
      for (let x = 0; x < contentWidth; x += 1) {
        const v = (resized.data[y * contentWidth + x] / 255 - 0.5) / 0.5;
        const o = y * width + x;
        data[o] = v;
        data[plane + o] = v;
        data[2 * plane + o] = v;
      }
    }
    return { data, width };
  }

  /**
   * 1行の文字画像（白地に黒の文字）を読む。
   * allowed を渡すと、その文字だけから選ぶ（日付は数字だけ、型番は英数字だけ、など）。
   */
  async recognize(gray: Gray, allowed?: Set<number> | null): Promise<RecResult> {
    const { data, width } = this.buildInput(gray);
    const tensor = new this.ort.Tensor("float32", data, [1, 3, REC_HEIGHT, width]);
    const feeds: Record<string, unknown> = { [this.session.inputNames[0]]: tensor };
    const outputs = await this.session.run(feeds);
    const out = outputs[this.session.outputNames[0]];
    const steps = out.dims[1];
    const classes = out.dims[2];
    if (classes !== this.charset.length) {
      throw new Error(
        `認識モデルの出力数(${classes})と文字辞書(${this.charset.length})が一致しません。`
      );
    }
    const probs = out.data;
    const chars: RecChar[] = [];
    let prev = -1;
    for (let t = 0; t < steps; t += 1) {
      const base = t * classes;
      let best = 0;
      let bestProb = probs[base];
      if (allowed) {
        for (const c of allowed) {
          const p = probs[base + c];
          if (p > bestProb) {
            bestProb = p;
            best = c;
          }
        }
      } else {
        for (let c = 1; c < classes; c += 1) {
          const p = probs[base + c];
          if (p > bestProb) {
            bestProb = p;
            best = c;
          }
        }
      }
      if (best !== 0 && best !== prev) {
        chars.push({ char: this.charset[best], prob: bestProb });
      }
      prev = best;
    }
    const text = chars.map((c) => c.char).join("");
    const sum = chars.reduce((acc, c) => acc + c.prob, 0);
    return {
      text,
      confidence: chars.length > 0 ? sum / chars.length : 0,
      minConfidence: chars.length > 0 ? Math.min(...chars.map((c) => c.prob)) : 0,
      chars,
    };
  }
}

/** 日付に使う文字（数字と年月日・区切り） */
export const CHARS_DATE = "0123456789年月日/-.．／";
/** 赤字（「3日目/3日」など）に使う文字 */
export const CHARS_RED = "0123456789日目/／〜~-";
/** 型番に使う文字（英数字・ハイフン・ローマ数字・括弧） */
export const CHARS_MODEL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-ー−ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ()（）/.";
