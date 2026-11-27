/**
 * 紙スキャン用の画像処理（ブラウザ / Node どちらでも動く純粋関数）。
 * DOM・canvas には依存しない。RGBA / グレースケールの配列だけを扱う。
 */

export type Rgba = { width: number; height: number; data: Uint8ClampedArray };
export type Gray = { width: number; height: number; data: Uint8ClampedArray };
export type Point = { x: number; y: number };
/** 左上・右上・右下・左下の順 */
export type Quad = [Point, Point, Point, Point];
export type Rect = { x: number; y: number; w: number; h: number };

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function toGray(img: Rgba): Gray {
  const { width, height, data } = img;
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, j = 0; i < out.length; i += 1, j += 4) {
    out[i] = (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000;
  }
  return { width, height, data: out };
}

/** 長辺が maxSide を超えるときだけ縮小する（面積平均に近い双線形） */
export function downscaleRgba(img: Rgba, maxSide: number): { img: Rgba; scale: number } {
  const longSide = Math.max(img.width, img.height);
  if (longSide <= maxSide) {
    return { img, scale: 1 };
  }
  const scale = maxSide / longSide;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  return { img: resizeRgba(img, w, h), scale };
}

/** 縮小時は箱型平均、拡大時は双線形で大きさを変える */
export function resizeRgba(img: Rgba, outW: number, outH: number): Rgba {
  const { width: sw, height: sh, data: src } = img;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const xRatio = sw / outW;
  const yRatio = sh / outH;
  if (xRatio > 1 || yRatio > 1) {
    for (let y = 0; y < outH; y += 1) {
      const y0 = Math.floor(y * yRatio);
      const y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((y + 1) * yRatio)));
      for (let x = 0; x < outW; x += 1) {
        const x0 = Math.floor(x * xRatio);
        const x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((x + 1) * xRatio)));
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let yy = y0; yy < y1; yy += 1) {
          for (let xx = x0; xx < x1; xx += 1) {
            const i = (yy * sw + xx) * 4;
            r += src[i];
            g += src[i + 1];
            b += src[i + 2];
            n += 1;
          }
        }
        const o = (y * outW + x) * 4;
        out[o] = r / n;
        out[o + 1] = g / n;
        out[o + 2] = b / n;
        out[o + 3] = 255;
      }
    }
    return { width: outW, height: outH, data: out };
  }
  for (let y = 0; y < outH; y += 1) {
    const fy = clamp((y + 0.5) * yRatio - 0.5, 0, sh - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < outW; x += 1) {
      const fx = clamp((x + 0.5) * xRatio - 0.5, 0, sw - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      const o = (y * outW + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const a = src[(y0 * sw + x0) * 4 + c] * (1 - wx) + src[(y0 * sw + x1) * 4 + c] * wx;
        const b = src[(y1 * sw + x0) * 4 + c] * (1 - wx) + src[(y1 * sw + x1) * 4 + c] * wx;
        out[o + c] = a * (1 - wy) + b * wy;
      }
      out[o + 3] = 255;
    }
  }
  return { width: outW, height: outH, data: out };
}

/** 四角形（傾き・遠近を含む）を出力サイズの長方形に補正して切り出す */
export function warpQuad(img: Rgba, quad: Quad, outW: number, outH: number): Rgba {
  const { width: sw, height: sh, data: src } = img;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const [tl, tr, br, bl] = quad;
  for (let y = 0; y < outH; y += 1) {
    const v = outH > 1 ? y / (outH - 1) : 0;
    const lx = tl.x + (bl.x - tl.x) * v;
    const ly = tl.y + (bl.y - tl.y) * v;
    const rx = tr.x + (br.x - tr.x) * v;
    const ry = tr.y + (br.y - tr.y) * v;
    for (let x = 0; x < outW; x += 1) {
      const u = outW > 1 ? x / (outW - 1) : 0;
      const sx = clamp(lx + (rx - lx) * u, 0, sw - 1);
      const sy = clamp(ly + (ry - ly) * u, 0, sh - 1);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const wx = sx - x0;
      const wy = sy - y0;
      const o = (y * outW + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const a = src[(y0 * sw + x0) * 4 + c] * (1 - wx) + src[(y0 * sw + x1) * 4 + c] * wx;
        const b = src[(y1 * sw + x0) * 4 + c] * (1 - wx) + src[(y1 * sw + x1) * 4 + c] * wx;
        out[o + c] = a * (1 - wy) + b * wy;
      }
      out[o + 3] = 255;
    }
  }
  return { width: outW, height: outH, data: out };
}

/** 90度ずつ回転（turns = 1 で時計回り 90 度） */
export function rotateRgba(img: Rgba, turns: number): Rgba {
  const t = ((turns % 4) + 4) % 4;
  if (t === 0) {
    return img;
  }
  const { width: w, height: h, data } = img;
  const outW = t % 2 === 1 ? h : w;
  const outH = t % 2 === 1 ? w : h;
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let nx: number;
      let ny: number;
      if (t === 1) {
        nx = h - 1 - y;
        ny = x;
      } else if (t === 2) {
        nx = w - 1 - x;
        ny = h - 1 - y;
      } else {
        nx = y;
        ny = w - 1 - x;
      }
      const i = (y * w + x) * 4;
      const o = (ny * outW + nx) * 4;
      out[o] = data[i];
      out[o + 1] = data[i + 1];
      out[o + 2] = data[i + 2];
      out[o + 3] = 255;
    }
  }
  return { width: outW, height: outH, data: out };
}

export function cropRgba(img: Rgba, rect: Rect): Rgba {
  const x0 = clamp(Math.round(rect.x), 0, img.width - 1);
  const y0 = clamp(Math.round(rect.y), 0, img.height - 1);
  const w = clamp(Math.round(rect.w), 1, img.width - x0);
  const h = clamp(Math.round(rect.h), 1, img.height - y0);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const srcStart = ((y0 + y) * img.width + x0) * 4;
    out.set(img.data.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

export function cropGray(img: Gray, rect: Rect): Gray {
  const x0 = clamp(Math.round(rect.x), 0, img.width - 1);
  const y0 = clamp(Math.round(rect.y), 0, img.height - 1);
  const w = clamp(Math.round(rect.w), 1, img.width - x0);
  const h = clamp(Math.round(rect.h), 1, img.height - y0);
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y += 1) {
    const srcStart = (y0 + y) * img.width + x0;
    out.set(img.data.subarray(srcStart, srcStart + w), y * w);
  }
  return { width: w, height: h, data: out };
}

/** 大津の方法（0〜255 のヒストグラムから分離しきい値を返す） */
export function otsuThreshold(hist: ArrayLike<number>): number {
  let total = 0;
  let sumAll = 0;
  for (let i = 0; i < 256; i += 1) {
    total += hist[i];
    sumAll += i * hist[i];
  }
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let bestVar = -1;
  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) {
      continue;
    }
    const wF = total - wB;
    if (wF === 0) {
      break;
    }
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) {
      bestVar = between;
      best = t;
    }
  }
  return best;
}

/** 箱型ぼかし（積分画像）。大きな明るさのムラ（影）の推定に使う */
export function boxBlur(gray: Gray, radius: number): Float32Array {
  const { width: w, height: h, data } = gray;
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < w; x += 1) {
      rowSum += data[y * w + x];
      integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w, x + radius + 1);
      const sum =
        integral[y1 * (w + 1) + x1] -
        integral[y0 * (w + 1) + x1] -
        integral[y1 * (w + 1) + x0] +
        integral[y0 * (w + 1) + x0];
      out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/**
 * 影・照明ムラを除いて背景を白に揃える（平坦化）。
 * 周囲の平均で割り、紙の地色を 255 付近にそろえる。
 */
export function flattenIllumination(gray: Gray, radius: number): Gray {
  const blur = boxBlur(gray, radius);
  const out = new Uint8ClampedArray(gray.data.length);
  for (let i = 0; i < out.length; i += 1) {
    const base = Math.max(blur[i], 1);
    out[i] = clamp((gray.data[i] / base) * 235, 0, 255);
  }
  return { width: gray.width, height: gray.height, data: out };
}

/** 画素値の下位 / 上位パーセンタイルでコントラストを伸ばす */
export function stretchContrast(gray: Gray, lowPct = 0.5, highPct = 70): Gray {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.data.length; i += 1) {
    hist[gray.data[i]] += 1;
  }
  const total = gray.data.length;
  const percentile = (pct: number): number => {
    const target = (total * pct) / 100;
    let acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc >= target) {
        return v;
      }
    }
    return 255;
  };
  const low = percentile(lowPct);
  const high = Math.max(low + 20, percentile(highPct));
  const out = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i += 1) {
    out[i] = clamp(((gray.data[i] - low) / (high - low)) * 255, 0, 255);
  }
  return { width: gray.width, height: gray.height, data: out };
}

/** グレースケールをニアレストでなく双線形で拡大・縮小する */
export function resizeGray(gray: Gray, outW: number, outH: number): Gray {
  const rgba = new Uint8ClampedArray(gray.width * gray.height * 4);
  for (let i = 0, j = 0; i < gray.data.length; i += 1, j += 4) {
    rgba[j] = rgba[j + 1] = rgba[j + 2] = gray.data[i];
    rgba[j + 3] = 255;
  }
  const resized = resizeRgba({ width: gray.width, height: gray.height, data: rgba }, outW, outH);
  const out = new Uint8ClampedArray(outW * outH);
  for (let i = 0, j = 0; i < out.length; i += 1, j += 4) {
    out[i] = resized.data[j];
  }
  return { width: outW, height: outH, data: out };
}
