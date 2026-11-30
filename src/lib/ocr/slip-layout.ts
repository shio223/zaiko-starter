/**
 * 作業予定用紙（日付 / 依頼者 / 出頭先 / 作業 の4行 + 日付行の検収印欄）の罫線を検出し、
 * 項目ごとの枠（セル）に分ける。罫線が検出できないときは標準の比率で分ける。
 *
 * 用紙画像は slip-detect で横幅 SLIP_WIDTH にそろえてある前提（大きさの基準が一定）。
 */
import {
  adaptiveDarkMask,
  colProjection,
  findPeaks,
  horizontalLineMask,
  rowProjection,
  verticalLineMask,
  type Peak,
} from "./line-detect";
import { boxBlur, clamp, rotateRgba, toGray, type Rect, type Rgba } from "./image-ops";

export type SlipCells = {
  /** 日付欄（年・月・日の印字と記入。検収印欄は含まない） */
  date: Rect;
  requester: Rect;
  site: Rect;
  work: Rect;
  /** 検収印欄（認識対象から除外する） */
  stamp: Rect;
};

export type SlipLayout = {
  /** 用紙画像（向きをそろえたもの）。cells はこの画像上の座標 */
  image: Rgba;
  /** 文字認識用：罫線を紙の色で消した画像 */
  ocrImage: Rgba;
  cells: SlipCells;
  /** 罫線から決められたか（false = 標準の比率で分けた） */
  fromLines: boolean;
  /** 検出した罫線（確認用） */
  lines: { rows: number[]; left: number; label: number; right: number; dateEnd: number };
};

/** 罫線が見つからないときの標準の分け方（外枠が画像の端近くにある想定） */
function defaultFrame(w: number, h: number) {
  const left = w * 0.02;
  const right = w * 0.98;
  const top = h * 0.03;
  const bottom = h * 0.97;
  const rowH = (bottom - top) / 4;
  return {
    rows: [0, 1, 2, 3, 4].map((i) => top + rowH * i),
    left,
    right,
    label: left + (right - left) * 0.13,
    dateEnd: left + (right - left) * 0.68,
  };
}

/**
 * 横罫線の候補から、外枠の上下と行の区切り（計5本）を選ぶ。
 * 行の高さがそろっている組ほど良い。4本しか無いときは、足りない上下の線を補う。
 */
function pickRowLines(peaks: Peak[], h: number, w: number): number[] | null {
  const strong = peaks.filter((p) => p.strength >= w * 0.3);
  if (strong.length >= 5) {
    let best: number[] | null = null;
    let bestScore = -Infinity;
    const n = strong.length;
    const idx = [0, 1, 2, 3, 4];
    const visit = (start: number, depth: number) => {
      if (depth === 5) {
        const ys = idx.map((i) => strong[i].pos);
        const gaps = [ys[1] - ys[0], ys[2] - ys[1], ys[3] - ys[2], ys[4] - ys[3]];
        const mean = gaps.reduce((a, b) => a + b, 0) / 4;
        if (mean < h * 0.1) {
          return;
        }
        const variance = gaps.reduce((a, g) => a + (g - mean) * (g - mean), 0) / 4;
        const regularity = Math.sqrt(variance) / mean;
        const strength = idx.reduce((a, i) => a + strong[i].strength, 0) / (5 * w);
        // 行の高さがそろっていること、線が長いこと、用紙全体を覆っていること
        const coverage = (ys[4] - ys[0]) / h;
        const score = strength + coverage - regularity * 3;
        if (score > bestScore) {
          bestScore = score;
          best = ys;
        }
        return;
      }
      for (let i = start; i <= n - (5 - depth); i += 1) {
        idx[depth] = i;
        visit(i + 1, depth + 1);
      }
    };
    visit(0, 0);
    return best;
  }
  if (strong.length === 4) {
    const ys = strong.map((p) => p.pos);
    const gaps = [ys[1] - ys[0], ys[2] - ys[1], ys[3] - ys[2]];
    const mean = gaps.reduce((a, b) => a + b, 0) / 3;
    if (Math.max(...gaps) > mean * 1.6 || Math.min(...gaps) < mean * 0.55) {
      return null;
    }
    // 上と下のどちらが欠けているか：余白の大きい側に補う
    const roomTop = ys[0];
    const roomBottom = h - ys[3];
    return roomTop > roomBottom ? [ys[0] - mean, ...ys] : [...ys, ys[3] + mean];
  }
  return null;
}

/** 罫線の画素を、周りの紙の明るさで塗りつぶした画像（文字の上を通る線も消える） */
function eraseLines(image: Rgba, lineMask: Uint8Array): Rgba {
  const { width: w, height: h, data } = image;
  const out = new Uint8ClampedArray(data);
  // 罫線の画素を1画素広げて、にじみも消す
  const grown = new Uint8Array(lineMask.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!lineMask[y * w + x]) {
        continue;
      }
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && yy < h && xx >= 0 && xx < w) {
            grown[yy * w + xx] = 1;
          }
        }
      }
    }
  }
  // 紙の色：各色の広い範囲の平均（文字より紙の方が圧倒的に多い）
  const channels = [0, 1, 2].map((c) => {
    const ch = new Uint8ClampedArray(w * h);
    for (let i = 0; i < ch.length; i += 1) {
      ch[i] = data[i * 4 + c];
    }
    return boxBlur({ width: w, height: h, data: ch }, 24);
  });
  for (let i = 0; i < grown.length; i += 1) {
    if (grown[i]) {
      out[i * 4] = Math.min(255, channels[0][i] * 1.04);
      out[i * 4 + 1] = Math.min(255, channels[1][i] * 1.04);
      out[i * 4 + 2] = Math.min(255, channels[2][i] * 1.04);
    }
  }
  return { width: w, height: h, data: out };
}

type Frame = { rows: number[]; left: number; label: number; right: number; dateEnd: number };

function analyzeOnce(slip: Rgba): { frame: Frame; fromLines: boolean; lineMask: Uint8Array; labelOnRight: boolean } {
  const { width: w, height: h } = slip;
  const gray = toGray(slip);
  const dark = adaptiveDarkMask(gray, Math.max(12, Math.round(w / 55)), 0.8);
  const hMask = horizontalLineMask(dark, w, h, Math.round(w * 0.08), 2, 4);
  const rowPeaks = findPeaks(rowProjection(hMask, w, h), w * 0.2, 6);
  const rows = pickRowLines(rowPeaks, h, w);

  const fallback = defaultFrame(w, h);
  if (!rows) {
    return { frame: fallback, fromLines: false, lineMask: hMask, labelOnRight: false };
  }
  const rowH = (rows[4] - rows[0]) / 4;
  const vMask = verticalLineMask(dark, w, h, Math.round(rowH * 0.5), 2, 4);

  // 下3行（依頼者〜作業）にまたがる縦線：左枠・項目名の区切り・右枠
  const bandFrom = Math.round(rows[1]);
  const bandTo = Math.round(rows[4]);
  const bandH = Math.max(1, bandTo - bandFrom);
  const vPeaks = findPeaks(colProjection(vMask, w, bandFrom, bandTo), bandH * 0.3, 4);
  // 横線の端（線の始まりと終わり）からも左右の枠がわかる
  let extLeft = w;
  let extRight = 0;
  for (const y of rows) {
    const row = clamp(Math.round(y), 0, h - 1) * w;
    for (let x = 0; x < w; x += 1) {
      if (hMask[row + x]) {
        extLeft = Math.min(extLeft, x);
        extRight = Math.max(extRight, x);
      }
    }
  }
  // 3行すべてを貫く縦線だけを枠の線とみなす（手書きの縦画は3行にまたがらない）
  const full = vPeaks.filter((p) => p.strength >= bandH * 0.5);
  const leftSide = full.filter((p) => p.pos < w * 0.32);
  const rightPeak = [...full].reverse().find((p) => p.pos > w * 0.8);
  const right = rightPeak ? rightPeak.pos : extRight > w * 0.85 ? extRight : fallback.right;
  /** 線より左に印字（項目名）があるか */
  const inkLeftOf = (x: number) => {
    let count = 0;
    const x1 = Math.max(0, Math.round(x) - 6);
    for (let y = bandFrom; y < bandTo; y += 1) {
      for (let xx = 0; xx < x1; xx += 1) {
        const i = y * w + xx;
        count += dark[i] && !hMask[i] && !vMask[i] ? 1 : 0;
      }
    }
    return count > bandH * 2;
  };
  let left: number;
  let label: number;
  if (leftSide.length >= 2) {
    left = leftSide[0].pos;
    label = leftSide[1].pos;
  } else if (leftSide.length === 1 && inkLeftOf(leftSide[0].pos)) {
    // 左枠が写っていない：見つかった線は項目名の区切り
    label = leftSide[0].pos;
    left = Math.max(0, label - (right - label) * 0.16);
  } else {
    left = leftSide.length === 1 ? leftSide[0].pos : extLeft < w * 0.15 ? extLeft : fallback.left;
    label = left + (right - left) * 0.144;
  }
  const span = right - left;
  // 項目名の列が右側にある＝用紙が上下逆さま
  const labelOnRight =
    leftSide.length === 0 && full.some((p) => p.pos < right - span * 0.05 && p.pos > right - span * 0.3);

  // 日付行の縦線：日付欄の右端（検収印欄の左端）
  const dateFrom = Math.round(rows[0]);
  const dateTo = Math.round(rows[1]);
  const dateH = Math.max(1, dateTo - dateFrom);
  const datePeaks = findPeaks(colProjection(vMask, w, dateFrom, dateTo), dateH * 0.6, 4).filter(
    (p) => p.pos > label + (right - label) * 0.4 && p.pos < right - span * 0.03
  );
  const dateEnd = datePeaks.length ? datePeaks[0].pos : label + (right - label) * 0.65;

  // 消すのは枠線の位置にある線だけ。手書きの長い縦画・横画は文字なので残す
  const tolH = Math.max(8, Math.round(rowH * 0.12));
  const tolV = Math.max(8, Math.round(w * 0.008));
  const lineMask = new Uint8Array(w * h);
  const nearRow = new Uint8Array(h);
  for (const y of rows) {
    for (let yy = Math.max(0, Math.round(y) - tolH); yy <= Math.min(h - 1, Math.round(y) + tolH); yy += 1) {
      nearRow[yy] = 1;
    }
  }
  const nearCol = new Uint8Array(w);
  const nearDateCol = new Uint8Array(w);
  const markCol = (target: Uint8Array, x: number) => {
    for (let xx = Math.max(0, Math.round(x) - tolV); xx <= Math.min(w - 1, Math.round(x) + tolV); xx += 1) {
      target[xx] = 1;
    }
  };
  markCol(nearCol, left);
  markCol(nearCol, label);
  markCol(nearCol, right);
  markCol(nearDateCol, dateEnd);
  const dateLimit = Math.round(rows[1]) + tolH;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (
        (hMask[i] && nearRow[y]) ||
        (vMask[i] && (nearCol[x] || (nearDateCol[x] && y <= dateLimit)))
      ) {
        lineMask[i] = 1;
      }
    }
  }

  return {
    frame: { rows, left, label, right, dateEnd },
    fromLines: true,
    lineMask,
    labelOnRight,
  };
}

/**
 * 用紙画像の罫線を見つけて項目の枠に分ける。
 * 期待する構造: 横罫線5本（外枠の上下 + 行の区切り3本）、縦罫線は左枠・項目名の区切り・右枠
 * （日付行だけ、日付欄と検収印欄の区切りが入る）。上下逆さまの写真は 180 度回して読み直す。
 */
export function analyzeLayout(slip: Rgba): SlipLayout {
  let image = slip;
  let result = analyzeOnce(image);
  if (result.labelOnRight) {
    const flipped = rotateRgba(slip, 2);
    const second = analyzeOnce(flipped);
    if (second.fromLines && !second.labelOnRight) {
      image = flipped;
      result = second;
    }
  }
  const { frame, fromLines, lineMask } = result;
  const { width: w, height: h } = image;
  const pad = Math.max(4, Math.round(w * 0.004));
  const cell = (row: number, x0: number, x1: number): Rect => {
    const y0 = frame.rows[row] + pad;
    const y1 = frame.rows[row + 1] - pad;
    const x = clamp(x0 + pad, 0, w - 2);
    const y = clamp(y0, 0, h - 2);
    return {
      x,
      y,
      w: clamp(x1 - pad - x, 2, w - x),
      h: clamp(y1 - y, 2, h - y),
    };
  };
  const cells: SlipCells = {
    date: cell(0, frame.label, frame.dateEnd),
    requester: cell(1, frame.label, frame.right),
    site: cell(2, frame.label, frame.right),
    work: cell(3, frame.label, frame.right),
    stamp: cell(0, frame.dateEnd, frame.right),
  };
  return {
    image,
    ocrImage: eraseLines(image, lineMask),
    cells,
    fromLines,
    lines: {
      rows: frame.rows.map((y) => Math.round(y)),
      left: Math.round(frame.left),
      label: Math.round(frame.label),
      right: Math.round(frame.right),
      dateEnd: Math.round(frame.dateEnd),
    },
  };
}
