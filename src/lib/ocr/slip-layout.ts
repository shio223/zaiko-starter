/**
 * 作業予定用紙（日付 / 依頼者 / 出頭先 / 作業 の4行 + 日付行の検収印欄）の罫線を検出し、
 * 項目ごとの枠（セル）に分ける。罫線が検出できないときは標準の比率で分ける。
 */
import { clamp, boxBlur, toGray, type Gray, type Rect, type Rgba } from "./image-ops";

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
  /** 傾きを補正した用紙画像。cells はこの画像上の座標 */
  image: Rgba;
  cells: SlipCells;
  /** 罫線から決められたか（false = 標準の比率で分けた） */
  fromLines: boolean;
};

type Peak = { pos: number; strength: number };

/** 紙の地色（上位の明るさ）を基準に、十分に暗い画素を「インク」とする */
function inkMask(gray: Gray): Uint8Array {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.data.length; i += 1) {
    hist[gray.data[i]] += 1;
  }
  let acc = 0;
  let paper = 255;
  const target = gray.data.length * 0.8;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (acc >= target) {
      paper = v;
      break;
    }
  }
  const blur = boxBlur(gray, Math.max(10, Math.round(gray.width / 70)));
  const mask = new Uint8Array(gray.data.length);
  for (let i = 0; i < mask.length; i += 1) {
    const v = gray.data[i];
    if (v < paper * 0.66 && v < blur[i] * 0.85) {
      mask[i] = 1;
    }
  }
  return mask;
}

/** プロファイルから「しきい値を超えて連続する区間」を見つけ、中心位置と強さを返す */
function findPeaks(profile: ArrayLike<number>, threshold: number, mergeGap: number): Peak[] {
  const peaks: Peak[] = [];
  let start = -1;
  let last = -1;
  const flush = () => {
    if (start < 0) {
      return;
    }
    let weight = 0;
    let sum = 0;
    let max = 0;
    for (let i = start; i <= last; i += 1) {
      weight += profile[i];
      sum += profile[i] * i;
      max = Math.max(max, profile[i]);
    }
    peaks.push({ pos: weight > 0 ? sum / weight : (start + last) / 2, strength: max });
    start = -1;
  };
  for (let i = 0; i < profile.length; i += 1) {
    if (profile[i] >= threshold) {
      if (start < 0) {
        start = i;
      } else if (i - last > mergeGap) {
        flush();
        start = i;
      }
      last = i;
    }
  }
  flush();
  return peaks;
}

/** 横罫線が最もそろって見える傾き（y 方向のずれ / x）を探す */
function estimateShear(mask: Uint8Array, w: number, h: number): number {
  const xs: number[] = [];
  const ys: number[] = [];
  const step = Math.max(1, Math.floor((w * h) / 60000));
  for (let i = 0; i < mask.length; i += step) {
    if (mask[i]) {
      xs.push(i % w);
      ys.push(Math.floor(i / w));
    }
  }
  if (xs.length < 200) {
    return 0;
  }
  let bestT = 0;
  let bestScore = -1;
  for (let k = -20; k <= 20; k += 1) {
    const t = k * 0.0035;
    const hist = new Float64Array(h + 2 * Math.ceil(w * 0.04) + 4);
    const offset = Math.ceil(w * 0.04) + 2;
    for (let n = 0; n < xs.length; n += 1) {
      const yy = Math.round(ys[n] - (xs[n] - w / 2) * t) + offset;
      if (yy >= 0 && yy < hist.length) {
        hist[yy] += 1;
      }
    }
    let score = 0;
    for (let i = 0; i < hist.length; i += 1) {
      score += hist[i] * hist[i];
    }
    if (score > bestScore) {
      bestScore = score;
      bestT = t;
    }
  }
  return bestT;
}

/** 横罫線がそろうように、y 方向に傾き分だけずらして画像を作り直す */
function shearRgba(img: Rgba, t: number): Rgba {
  if (Math.abs(t) < 1e-6) {
    return img;
  }
  const { width: w, height: h, data } = img;
  const out = new Uint8ClampedArray(data.length);
  out.fill(255);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const sy = y + (x - w / 2) * t;
      if (sy < 0 || sy > h - 1) {
        continue;
      }
      const y0 = Math.floor(sy);
      const y1 = Math.min(h - 1, y0 + 1);
      const wy = sy - y0;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        out[o + c] = data[(y0 * w + x) * 4 + c] * (1 - wy) + data[(y1 * w + x) * 4 + c] * wy;
      }
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

function rowProfile(mask: Uint8Array, w: number, h: number, x0: number, x1: number): Float32Array {
  const profile = new Float32Array(h);
  for (let y = 0; y < h; y += 1) {
    let c = 0;
    for (let x = x0; x < x1; x += 1) {
      c += mask[y * w + x];
    }
    profile[y] = c;
  }
  return profile;
}

/** 縦罫線の傾き（x 方向のずれ / y）を、縦罫線が最もそろって見えるように探す */
function estimateVerticalShear(mask: Uint8Array, w: number, y0: number, y1: number): number {
  const ymid = (y0 + y1) / 2;
  let bestU = 0;
  let bestScore = -1;
  for (let k = -12; k <= 12; k += 1) {
    const u = k * 0.0035;
    const hist = new Float64Array(w + 2);
    for (let y = y0; y < y1; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (mask[y * w + x]) {
          const xx = Math.round(x - (y - ymid) * u);
          if (xx >= 0 && xx < w) {
            hist[xx] += 1;
          }
        }
      }
    }
    let score = 0;
    for (let i = 0; i < hist.length; i += 1) {
      score += hist[i] * hist[i];
    }
    if (score > bestScore) {
      bestScore = score;
      bestU = u;
    }
  }
  return bestU;
}

/** y0〜y1 の範囲の列ごとのインク量。縦罫線の傾き u を補正して数える */
function colProfile(
  mask: Uint8Array,
  w: number,
  y0: number,
  y1: number,
  u = 0
): Float32Array {
  const profile = new Float32Array(w);
  const ymid = (y0 + y1) / 2;
  for (let y = y0; y < y1; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (mask[y * w + x]) {
        const xx = Math.round(x - (y - ymid) * u);
        if (xx >= 0 && xx < w) {
          profile[xx] += 1;
        }
      }
    }
  }
  return profile;
}

/**
 * 縦罫線の候補から「左枠・項目名の区切り・右枠」を選ぶ。
 * 用紙の端や影で余分な線が出ても、項目名の区切りが全体の6〜30%の位置にある組を選ぶ。
 */
function pickFrameLines(lines: Peak[]): { left: number; label: number; right: number } | null {
  if (lines.length < 3) {
    return null;
  }
  const right = lines[lines.length - 1].pos;
  for (let i = 0; i + 2 < lines.length; i += 1) {
    const ratio = (lines[i + 1].pos - lines[i].pos) / Math.max(right - lines[i].pos, 1);
    if (ratio >= 0.06 && ratio <= 0.3) {
      return { left: lines[i].pos, label: lines[i + 1].pos, right };
    }
  }
  return null;
}

/** 罫線が見つからないときの標準の分け方（用紙全体の外枠を想定） */
function defaultCells(w: number, h: number): SlipCells {
  const left = w * 0.04;
  const right = w * 0.96;
  const top = h * 0.06;
  const bottom = h * 0.94;
  const labelX = left + (right - left) * 0.17;
  const dateEndX = left + (right - left) * 0.75;
  const rowH = (bottom - top) / 4;
  const cell = (row: number, x0: number, x1: number): Rect => ({
    x: x0,
    y: top + rowH * row,
    w: x1 - x0,
    h: rowH,
  });
  return {
    date: cell(0, labelX, dateEndX),
    requester: cell(1, labelX, right),
    site: cell(2, labelX, right),
    work: cell(3, labelX, right),
    stamp: cell(0, dateEndX, right),
  };
}

function insetRect(rect: Rect, pad: number): Rect {
  return {
    x: rect.x + pad,
    y: rect.y + pad,
    w: Math.max(4, rect.w - pad * 2),
    h: Math.max(4, rect.h - pad * 2),
  };
}

/**
 * 用紙画像の罫線を見つけて項目の枠に分ける。
 * 期待する構造: 横罫線5本（外枠の上下 + 行の区切り3本）、縦罫線は左枠・項目名の区切り・右枠
 * （日付行だけ、日付欄と検収印欄の区切りが入る）。
 */
export function analyzeLayout(slip: Rgba, debug?: (info: Record<string, unknown>) => void): SlipLayout {
  const gray0 = toGray(slip);
  const mask0 = inkMask(gray0);
  const shear = estimateShear(mask0, slip.width, slip.height);
  const image = shearRgba(slip, shear);
  const { width: w, height: h } = image;
  const mask = shear === 0 ? mask0 : inkMask(toGray(image));

  // --- 横罫線 ---
  const rows = rowProfile(mask, w, h, 0, w);
  let maxRow = 0;
  for (let y = 0; y < h; y += 1) {
    maxRow = Math.max(maxRow, rows[y]);
  }
  let hLines = findPeaks(rows, maxRow * 0.5, 2);
  // 二重線・太線はひとつにまとめる
  hLines = hLines.reduce<Peak[]>((acc, peak) => {
    const prev = acc[acc.length - 1];
    if (prev && peak.pos - prev.pos < h * 0.06) {
      if (peak.strength > prev.strength) {
        acc[acc.length - 1] = peak;
      }
      return acc;
    }
    acc.push(peak);
    return acc;
  }, []);
  if (hLines.length > 5) {
    hLines = [...hLines].sort((a, b) => b.strength - a.strength).slice(0, 5).sort((a, b) => a.pos - b.pos);
  }

  debug?.({ shear, maxRow, w, h, hLines });
  if (hLines.length !== 5 || maxRow < w * 0.4) {
    return { image, cells: defaultCells(w, h), fromLines: false };
  }
  const ys = hLines.map((l) => l.pos);

  // --- 縦罫線（下3行：左枠・項目名の区切り・右枠） ---
  const lowerFrom = Math.round(ys[1]) + 3;
  const lowerTo = Math.round(ys[4]) - 3;
  const vShear = estimateVerticalShear(mask, w, lowerFrom, lowerTo);
  const cols = colProfile(mask, w, lowerFrom, lowerTo, vShear);
  const vLines = findPeaks(cols, (lowerTo - lowerFrom) * 0.5, 3);
  debug?.({ vLines, vShear, lowerFrom, lowerTo });
  const frameLines = pickFrameLines(vLines);
  if (!frameLines) {
    return { image, cells: defaultCells(w, h), fromLines: false };
  }
  const leftFrame = frameLines.left;
  const rightFrame = frameLines.right;
  const labelSep = frameLines.label;

  // --- 日付行の縦罫線（日付欄 | 検収 | 印） ---
  const dateCols = colProfile(mask, w, Math.round(ys[0]) + 3, Math.round(ys[1]) - 3, vShear);
  const dateV = findPeaks(dateCols, (ys[1] - ys[0] - 6) * 0.85, 3).filter(
    (p) => p.pos > labelSep + 20 && p.pos < rightFrame - 20
  );
  const dateEnd = dateV.length >= 2 ? dateV[dateV.length - 2].pos : dateV.length === 1 ? dateV[0].pos : leftFrame + (rightFrame - leftFrame) * 0.75;

  debug?.({ labelSep, leftFrame, rightFrame, dateV, dateEnd });
  const pad = Math.max(3, Math.round(w * 0.006));
  const row = (index: number, x0: number, x1: number): Rect => ({
    x: x0,
    y: ys[index],
    w: x1 - x0,
    h: ys[index + 1] - ys[index],
  });
  const cells: SlipCells = {
    date: insetRect(row(0, labelSep, dateEnd), pad),
    requester: insetRect(row(1, labelSep, rightFrame), pad),
    site: insetRect(row(2, labelSep, rightFrame), pad),
    work: insetRect(row(3, labelSep, rightFrame), pad),
    stamp: row(0, dateEnd, rightFrame),
  };
  // 外枠の外にはみ出さない
  (Object.keys(cells) as (keyof SlipCells)[]).forEach((key) => {
    const r = cells[key];
    const x = clamp(r.x, 0, w - 2);
    const y = clamp(r.y, 0, h - 2);
    cells[key] = { x, y, w: clamp(r.w, 2, w - x), h: clamp(r.h, 2, h - y) };
  });
  return { image, cells, fromLines: true };
}
