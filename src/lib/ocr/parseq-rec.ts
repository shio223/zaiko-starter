/**
 * NDLOCR-Lite（国立国会図書館, CC BY 4.0）の文字列認識モデル PARSeq（ONNX）を onnxruntime で動かす。
 * 手書きを含む日本語の行画像を読む。ブラウザ（onnxruntime-web）と Node で同じコードを使う。
 *
 * 入力: 1×3×24×256（RGB, (x/127.5 − 1)）。縦横比を保たずに引き伸ばす（NDLOCR-Lite と同じ）。
 * 出力: 1×31×7142 のスコア。0 = 文の終わり、1.. = 文字一覧の順。
 */
import type { Gray } from "./image-ops";
import type { OrtLike, OrtSessionLike, RecChar, RecResult } from "./ppocr-rec";

export class ParseqRecognizer {
  private readonly ort: OrtLike;
  private readonly session: OrtSessionLike;
  private readonly charset: string[];
  private readonly inputW: number;
  private readonly inputH: number;

  constructor(
    ort: OrtLike,
    session: OrtSessionLike,
    charset: string[],
    inputSize: { width: number; height: number } = { width: 256, height: 24 }
  ) {
    this.ort = ort;
    this.session = session;
    this.charset = charset;
    this.inputW = inputSize.width;
    this.inputH = inputSize.height;
  }

  /** 指定した文字に対応するクラス番号の集合（0 = 文の終わり は常に含める） */
  classesFor(chars: string): Set<number> {
    const wanted = new Set(Array.from(chars));
    const allowed = new Set<number>([0]);
    this.charset.forEach((c, i) => {
      if (wanted.has(c)) {
        allowed.add(i + 1);
      }
    });
    return allowed;
  }

  /** 灰色画像（白地に黒）を読む。allowed を渡すと、その文字だけから選ぶ */
  async recognize(gray: Gray, allowed?: Set<number>): Promise<RecResult> {
    const W = this.inputW;
    const H = this.inputH;
    const plane = W * H;
    const input = new Float32Array(3 * plane);
    const { width: sw, height: sh, data } = gray;
    for (let y = 0; y < H; y += 1) {
      // 双線形補間（cv2.INTER_LINEAR 相当：画素の中心を合わせる）
      const fy = Math.min(Math.max(((y + 0.5) * sh) / H - 0.5, 0), sh - 1);
      const y0 = Math.floor(fy);
      const y1 = Math.min(sh - 1, y0 + 1);
      const wy = fy - y0;
      for (let x = 0; x < W; x += 1) {
        const fx = Math.min(Math.max(((x + 0.5) * sw) / W - 0.5, 0), sw - 1);
        const x0 = Math.floor(fx);
        const x1 = Math.min(sw - 1, x0 + 1);
        const wx = fx - x0;
        const v =
          (data[y0 * sw + x0] * (1 - wx) + data[y0 * sw + x1] * wx) * (1 - wy) +
          (data[y1 * sw + x0] * (1 - wx) + data[y1 * sw + x1] * wx) * wy;
        const n = v / 127.5 - 1;
        const o = y * W + x;
        input[o] = n;
        input[plane + o] = n;
        input[2 * plane + o] = n;
      }
    }
    const tensor = new this.ort.Tensor("float32", input, [1, 3, H, W]);
    const outputs = await this.session.run({ [this.session.inputNames[0]]: tensor });
    const out = outputs[this.session.outputNames[0]];
    const [, steps, classes] = out.dims;
    const logits = out.data;

    const chars: RecChar[] = [];
    for (let t = 0; t < steps; t += 1) {
      const base = t * classes;
      let max = -Infinity;
      for (let c = 0; c < classes; c += 1) {
        const v = Number(logits[base + c]);
        if (v > max) max = v;
      }
      let sum = 0;
      for (let c = 0; c < classes; c += 1) {
        sum += Math.exp(Number(logits[base + c]) - max);
      }
      let best = 0;
      let bestV = -Infinity;
      for (let c = 0; c < classes; c += 1) {
        if (allowed && !allowed.has(c)) {
          continue;
        }
        const v = Number(logits[base + c]);
        if (v > bestV) {
          bestV = v;
          best = c;
        }
      }
      if (best === 0) {
        break;
      }
      chars.push({ char: this.charset[best - 1] ?? "", prob: Math.exp(bestV - max) / sum });
    }
    const text = chars.map((c) => c.char).join("");
    const confidence = chars.length ? chars.reduce((a, c) => a + c.prob, 0) / chars.length : 0;
    const minConfidence = chars.length ? Math.min(...chars.map((c) => c.prob)) : 0;
    return { text, confidence, minConfidence, chars };
  }
}
