/**
 * 写真の中から「紙（作業予定用紙）」を1枚ずつ見つけ、傾きを直して切り出す。
 * 紙は背景より彩度が低い（白〜灰色）ことを使う。1枚の写真に複数枚が写っていてもよい。
 */
import {
  boxBlur,
  clamp,
  cropRgba,
  downscaleRgba,
  otsuThreshold,
  toGray,
  warpQuad,
  type Point,
  type Quad,
  type Rgba,
} from "./image-ops";

export type DetectedSlip = {
  /** 元画像上の四角形（左上・右上・右下・左下） */
  quad: Quad;
  /** 傾き・遠近を補正して横長にそろえた切り出し画像 */
  image: Rgba;
  /** 写真全体に対する面積の比率 */
  areaRatio: number;
  /** 写真の中での中心位置（0〜1）。並び順の決定に使った */
  center: Point;
};

const DETECT_MAX_SIDE = 480;
const MIN_AREA_RATIO = 0.012;
const OUT_MIN_WIDTH = 900;
const OUT_MAX_WIDTH = 1600;

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 紙らしい画素（彩度が低く、極端に暗くない）のマスクを作る */
function buildPaperMask(small: Rgba): Uint8Array | null {
  const { width: w, height: h, data } = small;
  const satHist = new Uint32Array(256);
  const sat = new Uint8Array(w * h);
  const val = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < sat.length; i += 1, j += 4) {
    const r = data[j];
    const g = data[j + 1];
    const b = data[j + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    val[i] = mx;
    sat[i] = mx === 0 ? 0 : Math.round(((mx - mn) / mx) * 255);
    satHist[sat[i]] += 1;
  }
  const threshold = clamp(otsuThreshold(satHist), 14, 60);
  const mask = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (sat[i] <= threshold && val[i] >= 80) {
      mask[i] = 1;
      count += 1;
    }
  }
  const ratio = count / mask.length;
  // 紙が写っていない、または背景まで紙と区別できない（全面が同じ色）場合は検出できない
  if (ratio < MIN_AREA_RATIO || ratio > 0.92) {
    return null;
  }
  return mask;
}

/** 3×3 の範囲で縮める（mode=erode）/ 広げる（mode=dilate）を iterations 回くり返す */
function morph(
  mask: Uint8Array,
  w: number,
  h: number,
  iterations: number,
  mode: "erode" | "dilate"
): Uint8Array {
  let current = mask;
  const erode = mode === "erode";
  for (let step = 0; step < iterations; step += 1) {
    const next = new Uint8Array(current.length);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        let hit = erode ? 1 : 0;
        for (let dy = -1; dy <= 1 && (erode ? hit : !hit); dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const xx = x + dx;
            const yy = y + dy;
            // 画像の外は「背景」とみなす
            const v = xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : current[yy * w + xx];
            if (erode && !v) {
              hit = 0;
              break;
            }
            if (!erode && v) {
              hit = 1;
              break;
            }
          }
        }
        next[y * w + x] = hit;
      }
    }
    current = next;
  }
  return current;
}

/**
 * 罫線・文字で分断された紙を1つの塊につなぎ（閉じる処理）、
 * そのあと細い連結（背景の白っぽいノイズ・影）を切る（開く処理）。
 */
function solidifyPaper(mask: Uint8Array, w: number, h: number): Uint8Array {
  const closed = morph(morph(mask, w, h, 3, "dilate"), w, h, 3, "erode");
  return morph(morph(closed, w, h, 4, "erode"), w, h, 4, "dilate");
}

type Component = {
  /** labels 配列での番号（1 始まり） */
  id: number;
  area: number;
  tl: Point;
  tr: Point;
  br: Point;
  bl: Point;
};

function labelComponents(
  mask: Uint8Array,
  w: number,
  h: number
): { components: Component[]; labels: Int32Array } {
  const seen = new Uint8Array(mask.length);
  const labels = new Int32Array(mask.length);
  const stack = new Int32Array(mask.length);
  const result: Component[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) {
      continue;
    }
    const id = result.length + 1;
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    let area = 0;
    let minSum = Infinity;
    let maxSum = -Infinity;
    let minDiff = Infinity;
    let maxDiff = -Infinity;
    let tl: Point = { x: 0, y: 0 };
    let br: Point = { x: 0, y: 0 };
    let tr: Point = { x: 0, y: 0 };
    let bl: Point = { x: 0, y: 0 };
    while (sp > 0) {
      const i = stack[--sp];
      const x = i % w;
      const y = (i - x) / w;
      labels[i] = id;
      area += 1;
      const sum = x + y;
      const diff = x - y;
      if (sum < minSum) {
        minSum = sum;
        tl = { x, y };
      }
      if (sum > maxSum) {
        maxSum = sum;
        br = { x, y };
      }
      if (diff > maxDiff) {
        maxDiff = diff;
        tr = { x, y };
      }
      if (diff < minDiff) {
        minDiff = diff;
        bl = { x, y };
      }
      if (x > 0 && mask[i - 1] && !seen[i - 1]) {
        seen[i - 1] = 1;
        stack[sp++] = i - 1;
      }
      if (x < w - 1 && mask[i + 1] && !seen[i + 1]) {
        seen[i + 1] = 1;
        stack[sp++] = i + 1;
      }
      if (y > 0 && mask[i - w] && !seen[i - w]) {
        seen[i - w] = 1;
        stack[sp++] = i - w;
      }
      if (y < h - 1 && mask[i + w] && !seen[i + w]) {
        seen[i + w] = 1;
        stack[sp++] = i + w;
      }
    }
    result.push({ id, area, tl, tr, br, bl });
  }
  return { components: result, labels };
}

/**
 * 紙の輪郭が背景とつながって広がってしまうことがあるため、
 * 紙の中にある「黒い外枠（罫線）」の四隅から四角形を取り直す。
 * 枠が見つからなければ null（紙の輪郭をそのまま使う）。
 */
function refineByFrame(
  source: Rgba,
  labels: Int32Array,
  smallW: number,
  smallH: number,
  scale: number,
  comp: Component,
  roughQuad: Quad
): Quad | null {
  const xs = roughQuad.map((p) => p.x);
  const ys = roughQuad.map((p) => p.y);
  const x0 = clamp(Math.floor(Math.min(...xs)) - 4, 0, source.width - 1);
  const y0 = clamp(Math.floor(Math.min(...ys)) - 4, 0, source.height - 1);
  const x1 = clamp(Math.ceil(Math.max(...xs)) + 4, 1, source.width);
  const y1 = clamp(Math.ceil(Math.max(...ys)) + 4, 1, source.height);
  const crop = cropRgba(source, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  const gray = toGray(crop);
  const blur = boxBlur(gray, Math.max(8, Math.round(crop.width / 24)));
  const dark = new Uint8Array(crop.width * crop.height);
  for (let y = 0; y < crop.height; y += 1) {
    for (let x = 0; x < crop.width; x += 1) {
      const i = y * crop.width + x;
      const sx = clamp(Math.round((x0 + x) * scale), 0, smallW - 1);
      const sy = clamp(Math.round((y0 + y) * scale), 0, smallH - 1);
      // この紙の塊の内側にある暗い画素だけを枠候補にする（木目の暗い筋を除く）
      if (labels[sy * smallW + sx] === comp.id && gray.data[i] < blur[i] * 0.66) {
        dark[i] = 1;
      }
    }
  }
  const { components } = labelComponents(dark, crop.width, crop.height);
  if (components.length === 0) {
    return null;
  }
  const frame = components.reduce((best, c) => {
    const bw = Math.hypot(c.tr.x - c.tl.x, c.tr.y - c.tl.y);
    const bh = Math.hypot(c.bl.x - c.tl.x, c.bl.y - c.tl.y);
    const bestW = Math.hypot(best.tr.x - best.tl.x, best.tr.y - best.tl.y);
    const bestH = Math.hypot(best.bl.x - best.tl.x, best.bl.y - best.tl.y);
    return bw * bh > bestW * bestH ? c : best;
  });
  const fw = (Math.hypot(frame.tr.x - frame.tl.x, frame.tr.y - frame.tl.y) +
    Math.hypot(frame.br.x - frame.bl.x, frame.br.y - frame.bl.y)) / 2;
  const fh = (Math.hypot(frame.bl.x - frame.tl.x, frame.bl.y - frame.tl.y) +
    Math.hypot(frame.br.x - frame.tr.x, frame.br.y - frame.tr.y)) / 2;
  // 枠が写真の大部分を占め、横長であることを確認（文字だけの塊を枠と間違えない）
  if (fw < crop.width * 0.45 || fh < crop.height * 0.3 || fw / Math.max(fh, 1) < 1.2) {
    return null;
  }
  const corners: Quad = [frame.tl, frame.tr, frame.br, frame.bl].map((p) => ({
    x: p.x + x0,
    y: p.y + y0,
  })) as Quad;
  // 用紙の余白ぶん外側へ少し広げる
  const cx = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
  const cy = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
  const expand = 1.09;
  return corners.map((p) => ({
    x: clamp(cx + (p.x - cx) * expand, 0, source.width - 1),
    y: clamp(cy + (p.y - cy) * expand, 0, source.height - 1),
  })) as Quad;
}

/**
 * 枠から求めた四角形が、枠線の途切れで少し小さくなることがある。
 * 紙の輪郭の四隅が「枠の四隅の近く」にあるときだけ、外側（紙の端）を採用する。
 * 背景とつながって大きく外れた隅は採用しない。
 */
function mergeWithPaperQuad(frame: Quad, paper: Quad): Quad {
  const cx = (frame[0].x + frame[1].x + frame[2].x + frame[3].x) / 4;
  const cy = (frame[0].y + frame[1].y + frame[2].y + frame[3].y) / 4;
  const width = (dist(frame[0], frame[1]) + dist(frame[3], frame[2])) / 2;
  const tolerance = width * 0.12;
  return frame.map((f, i) => {
    const p = paper[i];
    if (dist(f, p) > tolerance) {
      return f;
    }
    const farther = dist(p, { x: cx, y: cy }) > dist(f, { x: cx, y: cy });
    return farther ? p : f;
  }) as Quad;
}

/** 横長になるよう四角形の頂点の並びを回す（縦向きに写した紙を横向きにそろえる） */
function orientLandscape(quad: Quad): Quad {
  const [tl, tr, br, bl] = quad;
  const horizontal = (dist(tl, tr) + dist(bl, br)) / 2;
  const vertical = (dist(tl, bl) + dist(tr, br)) / 2;
  return horizontal >= vertical ? quad : [bl, tl, tr, br];
}

function quadToImage(source: Rgba, quad: Quad): Rgba {
  const [tl, tr, br, bl] = quad;
  const w = (dist(tl, tr) + dist(bl, br)) / 2;
  const h = (dist(tl, bl) + dist(tr, br)) / 2;
  const outW = Math.round(clamp(w, OUT_MIN_WIDTH, OUT_MAX_WIDTH));
  const outH = Math.max(40, Math.round((outW * h) / Math.max(w, 1)));
  return warpQuad(source, quad, outW, outH);
}

/** 写真全体を1枚の紙として扱う（紙の検出に失敗したときの代わり） */
function wholeImageSlip(source: Rgba): DetectedSlip {
  const quad: Quad = orientLandscape([
    { x: 0, y: 0 },
    { x: source.width - 1, y: 0 },
    { x: source.width - 1, y: source.height - 1 },
    { x: 0, y: source.height - 1 },
  ]);
  return {
    quad,
    image: quadToImage(source, quad),
    areaRatio: 1,
    center: { x: 0.5, y: 0.5 },
  };
}

/**
 * 写真から紙を検出して並び順（上から下、同じ段は左から右）で返す。
 * 検出できなければ写真全体を1枚として返す（利用者が結果を確認・修正できる）。
 */
export function detectSlips(source: Rgba): { slips: DetectedSlip[]; fallback: boolean } {
  const { img: small, scale } = downscaleRgba(source, DETECT_MAX_SIDE);
  const mask = buildPaperMask(small);
  if (!mask) {
    return { slips: [wholeImageSlip(source)], fallback: true };
  }
  const solid = solidifyPaper(mask, small.width, small.height);
  const total = small.width * small.height;
  const labeled = labelComponents(solid, small.width, small.height);
  const components = labeled.components
    .filter((c) => c.area / total >= MIN_AREA_RATIO)
    .sort((a, b) => b.area - a.area)
    .slice(0, 8);

  const slips: DetectedSlip[] = [];
  for (const c of components) {
    // 縮小画像の座標を元画像の座標へ戻す
    const toSource = (p: Point): Point => ({
      x: clamp(p.x / scale, 0, source.width - 1),
      y: clamp(p.y / scale, 0, source.height - 1),
    });
    const roughQuad: Quad = [toSource(c.tl), toSource(c.tr), toSource(c.br), toSource(c.bl)];
    const framed = refineByFrame(
      source,
      labeled.labels,
      small.width,
      small.height,
      scale,
      c,
      roughQuad
    );
    const quad = orientLandscape(framed ? mergeWithPaperQuad(framed, roughQuad) : roughQuad);
    const [a, b, d, e] = quad;
    const w = (dist(a, b) + dist(e, d)) / 2;
    const h = (dist(a, e) + dist(b, d)) / 2;
    // 細長すぎる・小さすぎるものは紙ではない（木目の筋など）
    if (w < 80 || h < 40 || w / h > 6 || w / h < 1.1) {
      continue;
    }
    slips.push({
      quad,
      image: quadToImage(source, quad),
      areaRatio: c.area / total,
      center: {
        x: (a.x + b.x + d.x + e.x) / 4 / source.width,
        y: (a.y + b.y + d.y + e.y) / 4 / source.height,
      },
    });
  }

  if (slips.length === 0) {
    return { slips: [wholeImageSlip(source)], fallback: true };
  }

  // 上から下へ。ほぼ同じ高さなら左から右へ
  slips.sort((p, q) => {
    if (Math.abs(p.center.y - q.center.y) > 0.08) {
      return p.center.y - q.center.y;
    }
    return p.center.x - q.center.x;
  });
  return { slips, fallback: false };
}
