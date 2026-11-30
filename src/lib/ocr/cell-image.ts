/**
 * 項目枠（セル）の画像を、文字認識しやすい形に整える。
 *  - 赤い文字・印と、黒/青の文字を別のレイヤーに分ける
 *  - 影を除いて背景を白に、文字を濃くする
 *  - 横方向の余白で文字のまとまり（グループ）に分ける
 */
import {
  clamp,
  cropGray,
  flattenIllumination,
  stretchContrast,
  toGray,
  type Gray,
  type Rect,
  type Rgba,
} from "./image-ops";
import { adaptiveDarkMask } from "./line-detect";

export type CellLayers = {
  /** 黒・青の文字だけ（赤は白に置き換え済み）。明るさむら補正・コントラスト強調済み。白地に黒 */
  black: Gray;
  /** 黒・青の文字だけ（赤は紙の色に置き換え済み）。明るさ・コントラストは写真のまま */
  natural: Gray;
  /** 赤い文字・印だけ。白地に黒 */
  red: Gray;
  /** 赤い画素の数 */
  redPixels: number;
};

/**
 * 赤系（赤字・朱肉）かどうか。白色を基準にそろえた（ホワイトバランス補正後の）値で判定する。
 * 黒・灰色・青の文字は含めない。写真では赤字が暗く彩度も低いため、しきい値は低めにしてある。
 */
function isRedPixel(r: number, g: number, b: number): boolean {
  const other = Math.max(g, b);
  return r >= 100 && r - other >= 22 && r >= other * 1.15;
}

/** 紙の地色（明るい側の値）を各色で求め、紙が白（255）になるように補正する倍率 */
function whiteBalanceGains(cell: Rgba): [number, number, number] {
  const { data } = cell;
  const gains: [number, number, number] = [1, 1, 1];
  for (let c = 0; c < 3; c += 1) {
    const hist = new Uint32Array(256);
    let n = 0;
    for (let i = c; i < data.length; i += 4) {
      hist[data[i]] += 1;
      n += 1;
    }
    let acc = 0;
    let level = 255;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc >= n * 0.8) {
        level = v;
        break;
      }
    }
    gains[c] = 255 / Math.max(level, 80);
  }
  return gains;
}

/** 縁の罫線の名残を白にする幅 */
const EDGE_CLEAR = 3;

export function separateLayers(cell: Rgba): CellLayers {
  const { width: w, height: h, data } = cell;
  const redMask = new Uint8Array(w * h);
  /** 赤さの度合い（白色補正後の R − max(G,B)）。赤文字の濃淡を残すために使う */
  const redness = new Int16Array(w * h);
  let redPixels = 0;
  const [gr, gg, gb] = whiteBalanceGains(cell);
  for (let i = 0, j = 0; i < redMask.length; i += 1, j += 4) {
    const r = Math.min(255, data[j] * gr);
    const g = Math.min(255, data[j + 1] * gg);
    const b = Math.min(255, data[j + 2] * gb);
    redness[i] = r - Math.max(g, b);
    if (isRedPixel(r, g, b)) {
      redMask[i] = 1;
      redPixels += 1;
    }
  }
  // 黒い文字のレイヤーから赤を消すときは、縁のにじみまで含めて2画素ぶん広げる。
  // 赤文字を読むためのレイヤーは、文字が太りすぎないよう1画素だけ広げる。
  const grown = growMask(redMask, w, h, 2);
  const grownLight = growMask(redMask, w, h, 1);

  const gray = toGray(cell);
  const blackSource = new Uint8ClampedArray(gray.data);
  // 赤い画素は周囲の紙の色（明るい値）に置き換えて消す
  const paper = estimatePaperLevel(gray);
  for (let i = 0; i < blackSource.length; i += 1) {
    if (grown[i]) {
      blackSource[i] = paper;
    }
  }
  const radius = Math.max(8, Math.round(Math.min(w, h) / 3));
  let black = stretchContrast(
    flattenIllumination({ width: w, height: h, data: blackSource }, radius),
    0.5,
    60
  );
  black = clearEdges(black, EDGE_CLEAR);

  const redOut = new Uint8ClampedArray(w * h);
  redOut.fill(255);
  for (let i = 0; i < redOut.length; i += 1) {
    if (grownLight[i]) {
      // 赤さが強いほど黒く（文字の濃淡を残して、太りすぎを防ぐ）
      redOut[i] = clamp(255 - (redness[i] - 8) * 6, 0, 255);
    }
  }
  return {
    black,
    natural: { width: w, height: h, data: blackSource },
    red: { width: w, height: h, data: redOut },
    redPixels,
  };
}

function growMask(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!mask[y * w + x]) {
        continue;
      }
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && yy < h && xx >= 0 && xx < w) {
            out[yy * w + xx] = 1;
          }
        }
      }
    }
  }
  return out;
}

function estimatePaperLevel(gray: Gray): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.data.length; i += 1) {
    hist[gray.data[i]] += 1;
  }
  const target = gray.data.length * 0.75;
  let acc = 0;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (acc >= target) {
      return v;
    }
  }
  return 230;
}

function clearEdges(gray: Gray, width: number): Gray {
  const { width: w, height: h } = gray;
  const data = new Uint8ClampedArray(gray.data);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (x < width || y < width || x >= w - width || y >= h - width) {
        data[y * w + x] = 255;
      }
    }
  }
  return { width: w, height: h, data };
}

/** 文字（インク）とみなす画素：コントラスト補正後の濃い画素 */
export function inkBinary(gray: Gray, threshold = 140): Uint8Array {
  const out = new Uint8Array(gray.data.length);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = gray.data[i] < threshold ? 1 : 0;
  }
  return out;
}

/**
 * 横の空白で分ける前に、行（上下の空白）で分ける。2段に重ねて書かれた赤字などに使う。
 * 返す範囲は、行ごとに切り出した画像上の位置（y 方向）。
 */
export function segmentLines(gray: Gray, options: { minInk?: number } = {}): Rect[] {
  const { width: w, height: h } = gray;
  const ink = inkBinary(gray);
  const minInk = options.minInk ?? 12;
  const rowInk = new Uint16Array(h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      rowInk[y] += ink[y * w + x];
    }
  }
  const lines: Rect[] = [];
  let start = -1;
  for (let y = 0; y <= h; y += 1) {
    const has = y < h && rowInk[y] > 0;
    if (has && start < 0) {
      start = y;
    } else if (!has && start >= 0) {
      let count = 0;
      for (let yy = start; yy < y; yy += 1) {
        count += rowInk[yy];
      }
      if (count >= minInk && y - start >= 6) {
        lines.push({ x: 0, y: start, w, h: y - start });
      }
      start = -1;
    }
  }
  return lines;
}

export type TextGroup = {
  /** セル内での位置・大きさ */
  rect: Rect;
  /** グループ内のインク画素数 */
  inkPixels: number;
};

/**
 * 横方向の空白で文字のまとまりに分ける。
 * 空白が「文字の高さ × gapRatio」より広いところで区切る。
 * 小さなゴミ（数画素のノイズ）は無視する。
 */
export function segmentGroups(
  gray: Gray,
  options: { gapRatio?: number; minInk?: number } = {}
): TextGroup[] {
  const { width: w, height: h } = gray;
  const ink = inkBinary(gray);
  const minInk = options.minInk ?? Math.max(12, Math.round(h * 0.25));
  const colInk = new Uint16Array(w);
  const rowInk = new Uint16Array(h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (ink[y * w + x]) {
        colInk[x] += 1;
        rowInk[y] += 1;
      }
    }
  }
  // 文字の高さ：インクのある行の範囲（ごく薄い行は除く）
  let top = -1;
  let bottom = -1;
  const rowThreshold = Math.max(2, Math.round(w * 0.004));
  for (let y = 0; y < h; y += 1) {
    if (rowInk[y] >= rowThreshold) {
      if (top < 0) {
        top = y;
      }
      bottom = y;
    }
  }
  if (top < 0) {
    return [];
  }
  const textHeight = Math.max(8, bottom - top + 1);
  const gap = Math.max(6, Math.round(textHeight * (options.gapRatio ?? 0.8)));

  const groups: { x0: number; x1: number }[] = [];
  let start = -1;
  let last = -1;
  for (let x = 0; x < w; x += 1) {
    if (colInk[x] >= 1) {
      if (start < 0) {
        start = x;
      } else if (x - last > gap) {
        groups.push({ x0: start, x1: last });
        start = x;
      }
      last = x;
    }
  }
  if (start >= 0) {
    groups.push({ x0: start, x1: last });
  }

  const result: TextGroup[] = [];
  for (const g of groups) {
    let count = 0;
    let gTop = h;
    let gBottom = -1;
    for (let y = 0; y < h; y += 1) {
      for (let x = g.x0; x <= g.x1; x += 1) {
        if (ink[y * w + x]) {
          count += 1;
          if (y < gTop) {
            gTop = y;
          }
          if (y > gBottom) {
            gBottom = y;
          }
        }
      }
    }
    if (count < minInk || gBottom < 0) {
      continue;
    }
    result.push({
      rect: { x: g.x0, y: gTop, w: g.x1 - g.x0 + 1, h: gBottom - gTop + 1 },
      inkPixels: count,
    });
  }
  return result;
}

/** セル内のインク量の比率（0〜1）。空欄の判定に使う */
export function inkRatio(gray: Gray): number {
  const ink = inkBinary(gray);
  let count = 0;
  for (let i = 0; i < ink.length; i += 1) {
    count += ink[i];
  }
  return count / Math.max(1, ink.length);
}

/**
 * 写真のままの明るさの画像で、周囲より 3 割以上暗い画素の割合。
 * 強調処理をした画像だと空欄でも紙のむらが文字のように残るため、空欄の判定はこちらを使う。
 */
export function darkTextRatio(gray: Gray): number {
  const radius = Math.max(8, Math.round(Math.min(gray.width, gray.height) / 2));
  const mask = adaptiveDarkMask(gray, radius, 0.7);
  let count = 0;
  for (let i = 0; i < mask.length; i += 1) {
    count += mask[i];
  }
  return count / Math.max(1, mask.length);
}

/**
 * グループを文字認識用の画像に切り出す。
 * 上下左右に文字の高さの一定割合の余白をつけ、白で埋める。
 */
export function cropGroupImage(gray: Gray, rect: Rect, marginRatio = 0.22): Gray {
  const margin = Math.max(3, Math.round(rect.h * marginRatio));
  const x0 = clamp(rect.x - margin, 0, gray.width - 1);
  const y0 = clamp(rect.y - margin, 0, gray.height - 1);
  const x1 = clamp(rect.x + rect.w + margin, 1, gray.width);
  const y1 = clamp(rect.y + rect.h + margin, 1, gray.height);
  return cropGray(gray, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
}
