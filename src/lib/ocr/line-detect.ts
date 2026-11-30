/**
 * 罫線（長い横線・縦線）の検出に使う処理。
 * 影・照明むらに強いよう、周囲の明るさとの比で「暗い画素」を決める（適応的な二値化）。
 */
import { boxBlur, clamp, type Gray } from "./image-ops";

export type Peak = { pos: number; strength: number };

/**
 * 周囲（半径 radius）の平均より ratio 倍以上暗い画素を 1 にする。
 * 紙の上の文字・罫線は残り、影や紙の明るさのむらは消える。
 */
export function adaptiveDarkMask(gray: Gray, radius: number, ratio = 0.8): Uint8Array {
  const blur = boxBlur(gray, Math.max(2, Math.round(radius)));
  const mask = new Uint8Array(gray.data.length);
  for (let i = 0; i < mask.length; i += 1) {
    const v = gray.data[i];
    if (v < blur[i] * ratio && v < 235) {
      mask[i] = 1;
    }
  }
  return mask;
}

/**
 * 横方向に minLen 画素以上続く暗い線（横罫線）の画素を返す。
 * 少しの傾き・かすれに耐えるよう、上下 tol 画素の範囲をまとめて見て、gap 画素までの途切れは続きとみなす。
 */
export function horizontalLineMask(
  mask: Uint8Array,
  w: number,
  h: number,
  minLen: number,
  tol = 1,
  gap = 3
): Uint8Array {
  const out = new Uint8Array(w * h);
  const band = new Uint8Array(w);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - tol);
    const y1 = Math.min(h - 1, y + tol);
    for (let x = 0; x < w; x += 1) {
      let v = 0;
      for (let yy = y0; yy <= y1 && !v; yy += 1) {
        v = mask[yy * w + x];
      }
      band[x] = v;
    }
    let start = -1;
    let last = -1;
    const flush = () => {
      if (start >= 0 && last - start + 1 >= minLen) {
        for (let x = start; x <= last; x += 1) {
          out[y * w + x] = 1;
        }
      }
      start = -1;
    };
    for (let x = 0; x < w; x += 1) {
      if (band[x]) {
        if (start < 0) {
          start = x;
        } else if (x - last > gap + 1) {
          flush();
          start = x;
        }
        last = x;
      }
    }
    flush();
  }
  return out;
}

export type LineSet = {
  /** 選んだ線の位置（小さい順） */
  pos: number[];
  /** 間隔のばらつき（標準偏差 ÷ 平均）。小さいほど等間隔 */
  regularity: number;
  /** 線の強さの平均（span に対する比） */
  strength: number;
  score: number;
};

/**
 * 線の候補から、等間隔に並ぶ count 本の組を良い順に返す（表の罫線＝等間隔、木目や文字の画は不規則）。
 * 線が強く、間隔がそろい、広い範囲（extent に対する比）を覆う組ほど高得点。
 * minMeanGap より狭い間隔の組は除く。候補が多いときは強い順に maxCandidates 本だけ使う。
 */
export function rankRegularLines(
  peaks: Peak[],
  count: number,
  span: number,
  extent: number,
  minMeanGap: number,
  limit = 4,
  maxCandidates = 16
): LineSet[] {
  const pool = [...peaks]
    .sort((a, b) => b.strength - a.strength)
    .slice(0, maxCandidates)
    .sort((a, b) => a.pos - b.pos);
  const n = pool.length;
  if (n < count) {
    return [];
  }
  const results: LineSet[] = [];
  const idx = new Array<number>(count).fill(0);
  const visit = (start: number, depth: number) => {
    if (depth === count) {
      const ys = idx.map((i) => pool[i].pos);
      const gaps: number[] = [];
      for (let i = 1; i < count; i += 1) {
        gaps.push(ys[i] - ys[i - 1]);
      }
      const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      if (mean < minMeanGap) {
        return;
      }
      const variance = gaps.reduce((a, g) => a + (g - mean) * (g - mean), 0) / gaps.length;
      const regularity = Math.sqrt(variance) / mean;
      const strength = idx.reduce((a, i) => a + pool[i].strength, 0) / (count * span);
      const coverage = (ys[count - 1] - ys[0]) / extent;
      results.push({ pos: ys, regularity, strength, score: strength + coverage - regularity * 3 });
      return;
    }
    for (let i = start; i <= n - (count - depth); i += 1) {
      idx[depth] = i;
      visit(i + 1, depth + 1);
    }
  };
  visit(0, 0);
  results.sort((a, b) => b.score - a.score);
  // ほぼ同じ組（位置のずれが小さい）は重複とみなす
  const unique: LineSet[] = [];
  for (const r of results) {
    const dup = unique.some((u) => u.pos.every((p, i) => Math.abs(p - r.pos[i]) < minMeanGap * 0.15));
    if (!dup) {
      unique.push(r);
    }
    if (unique.length >= limit) {
      break;
    }
  }
  return unique;
}

/** 縦方向に minLen 画素以上続く暗い線（縦罫線）の画素を返す */
export function verticalLineMask(
  mask: Uint8Array,
  w: number,
  h: number,
  minLen: number,
  tol = 1,
  gap = 3
): Uint8Array {
  const out = new Uint8Array(w * h);
  const band = new Uint8Array(h);
  for (let x = 0; x < w; x += 1) {
    const x0 = Math.max(0, x - tol);
    const x1 = Math.min(w - 1, x + tol);
    for (let y = 0; y < h; y += 1) {
      let v = 0;
      const row = y * w;
      for (let xx = x0; xx <= x1 && !v; xx += 1) {
        v = mask[row + xx];
      }
      band[y] = v;
    }
    let start = -1;
    let last = -1;
    const flush = () => {
      if (start >= 0 && last - start + 1 >= minLen) {
        for (let y = start; y <= last; y += 1) {
          out[y * w + x] = 1;
        }
      }
      start = -1;
    };
    for (let y = 0; y < h; y += 1) {
      if (band[y]) {
        if (start < 0) {
          start = y;
        } else if (y - last > gap + 1) {
          flush();
          start = y;
        }
        last = y;
      }
    }
    flush();
  }
  return out;
}

/** 行ごと（x0〜x1）の画素数 */
export function rowProjection(
  mask: Uint8Array,
  w: number,
  h: number,
  x0 = 0,
  x1 = w
): Float32Array {
  const out = new Float32Array(h);
  for (let y = 0; y < h; y += 1) {
    let c = 0;
    const row = y * w;
    for (let x = x0; x < x1; x += 1) {
      c += mask[row + x];
    }
    out[y] = c;
  }
  return out;
}

/** 列ごと（y0〜y1）の画素数 */
export function colProjection(
  mask: Uint8Array,
  w: number,
  y0: number,
  y1: number
): Float32Array {
  const out = new Float32Array(w);
  for (let y = Math.max(0, y0); y < y1; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      out[x] += mask[row + x];
    }
  }
  return out;
}

/** プロファイルの「しきい値を超える区間」ごとに、重心の位置と最大値を返す */
export function findPeaks(profile: ArrayLike<number>, threshold: number, mergeGap: number): Peak[] {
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

/**
 * 横線が最もそろって見える回転角（ラジアン）を探す。
 * 暗い画素を各角度で y 方向に投影し、投影の「とがり具合」（2乗和）が最大の角度を選ぶ。
 */
export function estimateSkew(
  mask: Uint8Array,
  w: number,
  h: number,
  maxDeg = 15,
  stepDeg = 0.5
): number {
  const xs: number[] = [];
  const ys: number[] = [];
  const total = w * h;
  const step = Math.max(1, Math.floor(total / 400000));
  for (let i = 0; i < total; i += step) {
    if (mask[i]) {
      xs.push(i % w);
      ys.push((i - (i % w)) / w);
    }
  }
  if (xs.length < 300) {
    return 0;
  }
  const cx = w / 2;
  const cy = h / 2;
  const diag = Math.ceil(Math.hypot(w, h)) + 4;
  const hist = new Float64Array(diag * 2);
  const scoreAt = (deg: number): number => {
    const t = (deg * Math.PI) / 180;
    const s = Math.sin(t);
    const c = Math.cos(t);
    hist.fill(0);
    for (let n = 0; n < xs.length; n += 1) {
      const yy = Math.round(-(xs[n] - cx) * s + (ys[n] - cy) * c) + diag;
      hist[yy] += 1;
    }
    let score = 0;
    for (let i = 0; i < hist.length; i += 1) {
      score += hist[i] * hist[i];
    }
    return score;
  };
  let best = 0;
  let bestScore = -1;
  for (let deg = -maxDeg; deg <= maxDeg + 1e-9; deg += stepDeg) {
    const score = scoreAt(deg);
    if (score > bestScore) {
      bestScore = score;
      best = deg;
    }
  }
  // 細かく詰める
  for (let deg = best - stepDeg; deg <= best + stepDeg + 1e-9; deg += stepDeg / 5) {
    const score = scoreAt(deg);
    if (score > bestScore) {
      bestScore = score;
      best = deg;
    }
  }
  return (best * Math.PI) / 180;
}

export type Rotation = {
  angle: number;
  /** 回転後の画像の大きさ */
  width: number;
  height: number;
  /** 回転後の座標 → 回転前の座標 */
  toSource: (x: number, y: number) => { x: number; y: number };
};

/**
 * 画像を angle（ラジアン）だけ回転して、横線が水平になるようにする（はみ出さない大きさに広げる）。
 * 余白は白で埋める。
 */
export function rotateGray(gray: Gray, angle: number): { image: Gray; rotation: Rotation } {
  const { width: w, height: h, data } = gray;
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const outW = Math.ceil(Math.abs(w * c) + Math.abs(h * s));
  const outH = Math.ceil(Math.abs(w * s) + Math.abs(h * c));
  const cx = w / 2;
  const cy = h / 2;
  const ocx = outW / 2;
  const ocy = outH / 2;
  const toSource = (x: number, y: number) => {
    // 回転後の画像で水平に見えるよう、元画像では angle だけ傾いている
    const dx = x - ocx;
    const dy = y - ocy;
    return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
  };
  const out = new Uint8ClampedArray(outW * outH);
  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      const p = toSource(x, y);
      const sx = p.x;
      const sy = p.y;
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) {
        out[y * outW + x] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(w - 1, x0 + 1);
      const y1 = Math.min(h - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const top = data[y0 * w + x0] * (1 - fx) + data[y0 * w + x1] * fx;
      const bottom = data[y1 * w + x0] * (1 - fx) + data[y1 * w + x1] * fx;
      out[y * outW + x] = clamp(Math.round(top * (1 - fy) + bottom * fy), 0, 255);
    }
  }
  return {
    image: { width: outW, height: outH, data: out },
    rotation: { angle, width: outW, height: outH, toSource },
  };
}
