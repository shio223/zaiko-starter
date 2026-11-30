/**
 * 写真の中から「紙（作業予定用紙）」を1枚ずつ見つけ、傾きを直して切り出す。1枚の写真に複数枚が写っていてもよい。
 *
 * 1. 罫線の格子（用紙の表）を探す：写真全体の傾きを直し、長い横線・縦線が集まった四角形を用紙とする。
 *    影・背景の色・写真の解像度に左右されにくい。
 * 2. 格子が見つからないとき：紙は背景より彩度が低い（白〜灰色）ことを使って探す。
 * 3. それでも見つからないとき：写真全体を1枚として扱う。
 *
 * 切り出した用紙は横幅 SLIP_WIDTH にそろえる（後の処理の大きさの基準を一定にするため）。
 */
import {
  adaptiveDarkMask,
  type Peak,
  colProjection,
  estimateSkew,
  findPeaks,
  horizontalLineMask,
  rotateGray,
  rowProjection,
  verticalLineMask,
} from "./line-detect";
import {
  boxBlur,
  clamp,
  cropRgba,
  downscaleRgba,
  otsuThreshold,
  toGray,
  warpQuad,
  type Gray,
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
/** 格子（罫線）を探すときの作業用の大きさ（長辺） */
const GRID_MAX_SIDE = 1000;
/** 切り出した用紙の横幅（画素） */
export const SLIP_WIDTH = 1400;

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
  const outW = SLIP_WIDTH;
  const outH = Math.max(40, Math.round((outW * h) / Math.max(w, 1)));
  return warpQuad(source, quad, outW, outH);
}

function expandQuad(quad: Quad, ratio: number, maxW: number, maxH: number): Quad {
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  return quad.map((p) => ({
    x: clamp(cx + (p.x - cx) * ratio, 0, maxW - 1),
    y: clamp(cy + (p.y - cy) * ratio, 0, maxH - 1),
  })) as Quad;
}

export type GridDebug = {
  /** 写真全体の傾き（度） */
  skewDeg: number;
  workWidth: number;
  workHeight: number;
  /** 見つかった格子の候補（作業用画像の座標）と採否 */
  candidates: { x: number; y: number; w: number; h: number; hLines: number; vLines: number; accepted: boolean }[];
};

/**
 * 罫線の格子から用紙を探す。
 * 写真全体の傾きを直してから、長い横線・縦線を取り出し、つながった格子ごとに四隅を求める。
 */
function detectByGrid(source: Rgba, debug?: GridDebug): Quad[] {
  const { img: work, scale } = downscaleRgba(source, GRID_MAX_SIDE);
  const gray = toGray(work);
  const radius = Math.max(8, Math.round(Math.max(work.width, work.height) / 60));
  const skew = estimateSkew(adaptiveDarkMask(gray, radius), work.width, work.height);
  const { image: rotated, rotation } = rotateGray(gray, skew);
  const w = rotated.width;
  const h = rotated.height;
  const dark = adaptiveDarkMask(rotated, radius);
  const minH = Math.max(30, Math.round(w * 0.05));
  const minV = Math.max(18, Math.round(h * 0.022));
  const hMask = horizontalLineMask(dark, w, h, minH);
  const vMask = verticalLineMask(dark, w, h, minV);
  const grid = new Uint8Array(w * h);
  for (let i = 0; i < grid.length; i += 1) {
    grid[i] = hMask[i] | vMask[i];
  }
  const joined = morph(grid, w, h, 2, "dilate");
  const { components, labels } = labelComponents(joined, w, h);
  if (debug) {
    debug.skewDeg = (skew * 180) / Math.PI;
    debug.workWidth = w;
    debug.workHeight = h;
  }

  type Box = { comp: Component; x0: number; y0: number; x1: number; y1: number };
  const boxes: Box[] = [];
  for (const comp of components) {
    if (comp.area < 200) {
      continue;
    }
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    for (let i = 0; i < labels.length; i += 1) {
      if (labels[i] === comp.id) {
        const x = i % w;
        const y = (i - x) / w;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    boxes.push({ comp, x0, y0, x1, y1 });
  }

  // 左枠などが格子から少し離れて別の塊になることがあるため、
  // 縦方向に大きく重なり、横に近接する塊は同じ用紙としてまとめる
  const group = new Int32Array(components.length + 1);
  for (let i = 0; i < group.length; i += 1) {
    group[i] = i;
  }
  const root = (id: number): number => {
    while (group[id] !== id) {
      group[id] = group[group[id]];
      id = group[id];
    }
    return id;
  };
  const near = Math.max(8, Math.round(w * 0.04));
  for (const a of boxes) {
    for (const b of boxes) {
      if (a === b) {
        continue;
      }
      // b が「a の左右にある、a と同じくらいの高さの縦線」のときだけまとめる
      const ah = a.y1 - a.y0 + 1;
      const bh = b.y1 - b.y0 + 1;
      const bw = b.x1 - b.x0 + 1;
      const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const gapX = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
      const lineLike = bw <= Math.max(12, w * 0.05) && bh >= ah * 0.6 && bh <= ah * 1.4;
      if (ah > 30 && lineLike && overlap >= ah * 0.6 && gapX <= near) {
        group[root(b.comp.id)] = root(a.comp.id);
      }
    }
  }
  const merged = new Map<number, Box>();
  for (const box of boxes) {
    const r = root(box.comp.id);
    const cur = merged.get(r);
    if (!cur) {
      merged.set(r, { ...box });
    } else {
      cur.x0 = Math.min(cur.x0, box.x0);
      cur.y0 = Math.min(cur.y0, box.y0);
      cur.x1 = Math.max(cur.x1, box.x1);
      cur.y1 = Math.max(cur.y1, box.y1);
      if (box.comp.area > cur.comp.area) {
        cur.comp = box.comp;
      }
    }
  }
  const inGroup = (label: number, r: number) => label > 0 && root(label) === r;

  const quads: Quad[] = [];
  for (const [groupId, box] of merged) {
    const bw = box.x1 - box.x0 + 1;
    const bh = box.y1 - box.y0 + 1;
    const long = Math.max(bw, bh);
    const short = Math.min(bw, bh);
    const entry = { x: box.x0, y: box.y0, w: bw, h: bh, hLines: 0, vLines: 0, accepted: false };
    debug?.candidates.push(entry);
    if (long < w * 0.12 || short < 30 || long / short < 1.3 || long / short > 9) {
      continue;
    }
    const frame = measureGrid(hMask, vMask, (label) => inGroup(label, groupId), labels, w, box.x0, box.y0, bw, bh);
    entry.hLines = frame.hCount;
    entry.vLines = frame.vCount;
    entry.accepted = frame.rect !== null;
    if (!frame.rect) {
      continue;
    }
    const toSource = (x: number, y: number): Point => {
      const local = frame.toBox(x, y);
      const q = rotation.toSource(local.x + box.x0, local.y + box.y0);
      return { x: q.x / scale, y: q.y / scale };
    };
    const r = frame.rect;
    const rectQuad: Quad = [
      toSource(r.left, r.top),
      toSource(r.right, r.top),
      toSource(r.right, r.bottom),
      toSource(r.left, r.bottom),
    ];
    // 遠近のゆがみがあるときは格子の対角の端点を使う（罫線から求めた四隅に十分近い場合だけ）
    const c = box.comp;
    const extreme: Quad = [c.tl, c.tr, c.br, c.bl].map((p) => {
      const q = rotation.toSource(p.x, p.y);
      return { x: q.x / scale, y: q.y / scale };
    }) as Quad;
    const size = Math.max(dist(rectQuad[0], rectQuad[1]), dist(rectQuad[0], rectQuad[3]));
    const quad = rectQuad.map((p, i) =>
      dist(p, extreme[i]) < size * 0.04 ? extreme[i] : p
    ) as Quad;
    quads.push(expandQuad(quad, 1.025, source.width, source.height));
  }
  // ほかの用紙の内側に入っている候補（表の中の小さな枠など）は除く
  return quads.filter((q, i) => {
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
    const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
    const area = dist(q[0], q[1]) * dist(q[0], q[3]);
    return !quads.some((o, j) => {
      if (j === i || dist(o[0], o[1]) * dist(o[0], o[3]) <= area) {
        return false;
      }
      const xs = o.map((p) => p.x);
      const ys = o.map((p) => p.y);
      return cx > Math.min(...xs) && cx < Math.max(...xs) && cy > Math.min(...ys) && cy < Math.max(...ys);
    });
  });
}

type GridFrame = {
  hCount: number;
  vCount: number;
  /** 局所的な傾きを直した座標での外枠（見つからなければ null） */
  rect: { left: number; top: number; right: number; bottom: number } | null;
  /** 傾きを直した座標 → 候補の枠内の座標 */
  toBox: (x: number, y: number) => Point;
};

/** マスク（1=線）を、回転に使える灰色画像（線=0、背景=255）にする */
function maskToGray(mask: Uint8Array, w: number, h: number): Gray {
  const data = new Uint8ClampedArray(w * h);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = mask[i] ? 0 : 255;
  }
  return { width: w, height: h, data };
}

/**
 * 候補の格子について、局所的な傾きを直してから横線・縦線の本数と外枠を求める。
 * 用紙は横罫線5本（上下の枠＋行の区切り3本）、縦罫線は左右の枠と項目名の区切り。
 */
function measureGrid(
  hMask: Uint8Array,
  vMask: Uint8Array,
  belongs: (label: number) => boolean,
  labels: Int32Array,
  w: number,
  bx: number,
  by: number,
  bw: number,
  bh: number
): GridFrame {
  const pad = 4;
  const sw = bw + pad * 2;
  const sh = bh + pad * 2;
  const subH = new Uint8Array(sw * sh);
  const subV = new Uint8Array(sw * sh);
  for (let y = 0; y < bh; y += 1) {
    for (let x = 0; x < bw; x += 1) {
      const i = (by + y) * w + bx + x;
      if (belongs(labels[i])) {
        const o = (y + pad) * sw + x + pad;
        subH[o] = hMask[i];
        subV[o] = vMask[i];
      }
    }
  }
  const angle = estimateSkew(subH, sw, sh, 8, 0.5);
  const rh = rotateGray(maskToGray(subH, sw, sh), angle);
  const rv = rotateGray(maskToGray(subV, sw, sh), angle);
  const rw = rh.image.width;
  const rhh = rh.image.height;
  const toMask = (g: Gray) => {
    const m = new Uint8Array(g.data.length);
    for (let i = 0; i < m.length; i += 1) {
      m[i] = g.data[i] < 128 ? 1 : 0;
    }
    return m;
  };
  const mh = toMask(rh.image);
  const mv = toMask(rv.image);
  const hPeaks = findPeaks(rowProjection(mh, rw, rhh), bw * 0.4, 3);
  const vPeaks = findPeaks(colProjection(mv, rw, 0, rhh), bh * 0.4, 3);
  const toBox = (x: number, y: number): Point => {
    const p = rh.rotation.toSource(x, y);
    return { x: p.x - pad, y: p.y - pad };
  };
  const median = (values: number[]) => {
    const sorted = [...values].sort((x, y) => x - y);
    return sorted[Math.floor(sorted.length / 2)];
  };
  /** 各罫線の端（線の始まりと終わり）の中央値。枠の縦線がかすれていても外枠の位置がわかる */
  const lineExtent = (mask: Uint8Array, peaks: Peak[], horizontal: boolean) => {
    const starts: number[] = [];
    const ends: number[] = [];
    const len = horizontal ? rw : rhh;
    for (const peak of peaks) {
      let first = -1;
      let last = -1;
      for (let d = -2; d <= 2; d += 1) {
        const line = Math.round(peak.pos) + d;
        if (line < 0 || line >= (horizontal ? rhh : rw)) {
          continue;
        }
        for (let t = 0; t < len; t += 1) {
          const v = horizontal ? mask[line * rw + t] : mask[t * rw + line];
          if (v) {
            if (first < 0 || t < first) first = t;
            if (t > last) last = t;
          }
        }
      }
      if (first >= 0) {
        starts.push(first);
        ends.push(last);
      }
    }
    return starts.length ? { start: median(starts), end: median(ends) } : null;
  };

  const landscape = hPeaks.length >= 4 || (hPeaks.length >= 3 && vPeaks.length >= 2);
  const portrait = !landscape && (vPeaks.length >= 4 || (vPeaks.length >= 3 && hPeaks.length >= 2));
  if (landscape) {
    const ext = lineExtent(mh, hPeaks, true);
    if (ext && ext.end - ext.start > bw * 0.5) {
      return {
        hCount: hPeaks.length,
        vCount: vPeaks.length,
        rect: { left: ext.start, right: ext.end, top: hPeaks[0].pos, bottom: hPeaks[hPeaks.length - 1].pos },
        toBox,
      };
    }
  }
  if (portrait) {
    const ext = lineExtent(mv, vPeaks, false);
    if (ext && ext.end - ext.start > bh * 0.5) {
      return {
        hCount: hPeaks.length,
        vCount: vPeaks.length,
        rect: { left: vPeaks[0].pos, right: vPeaks[vPeaks.length - 1].pos, top: ext.start, bottom: ext.end },
        toBox,
      };
    }
  }
  return { hCount: hPeaks.length, vCount: vPeaks.length, rect: null, toBox };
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
export function detectSlips(
  source: Rgba,
  debug?: GridDebug
): { slips: DetectedSlip[]; fallback: boolean; method: "grid" | "paper" | "whole" } {
  const gridQuads = detectByGrid(source, debug);
  if (gridQuads.length > 0) {
    const total = source.width * source.height;
    const slips = gridQuads.map((q) => {
      const quad = orientLandscape(q);
      const [a, b, d, e] = quad;
      return {
        quad,
        image: quadToImage(source, quad),
        areaRatio: ((dist(a, b) + dist(e, d)) / 2) * ((dist(a, e) + dist(b, d)) / 2) / total,
        center: {
          x: (a.x + b.x + d.x + e.x) / 4 / source.width,
          y: (a.y + b.y + d.y + e.y) / 4 / source.height,
        },
      };
    });
    return { slips: sortSlips(slips), fallback: false, method: "grid" };
  }
  return detectByPaper(source);
}

/** 上から下へ。ほぼ同じ高さなら左から右へ */
function sortSlips(slips: DetectedSlip[]): DetectedSlip[] {
  return [...slips].sort((p, q) => {
    if (Math.abs(p.center.y - q.center.y) > 0.08) {
      return p.center.y - q.center.y;
    }
    return p.center.x - q.center.x;
  });
}

/** 紙の色（彩度が低い）で探す。罫線の格子が見つからないときの代わり */
function detectByPaper(source: Rgba): {
  slips: DetectedSlip[];
  fallback: boolean;
  method: "paper" | "whole";
} {
  const { img: small, scale } = downscaleRgba(source, DETECT_MAX_SIDE);
  const mask = buildPaperMask(small);
  if (!mask) {
    return { slips: [wholeImageSlip(source)], fallback: true, method: "whole" };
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
    return { slips: [wholeImageSlip(source)], fallback: true, method: "whole" };
  }
  return { slips: sortSlips(slips), fallback: false, method: "paper" };
}
