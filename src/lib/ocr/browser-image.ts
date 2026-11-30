/**
 * ブラウザで画像ファイル ⇔ RGBA（文字認識用）⇔ JPEG を変換する。
 * 写真の向き（EXIF）はブラウザが画像を表示するときの向きに合わせられる。
 */
import { downscaleRgba, type Gray, type Rect, type Rgba } from "./image-ops";

/** 文字認識に使う写真の長辺（これより大きい写真は縮小して読み取る） */
const OCR_MAX_SIDE = 2400;
/** これ以下の画素数なら原寸で取り出す（iOS Safari の canvas 上限 約1677万画素より小さく） */
const FULL_DECODE_MAX_PIXELS = 16_000_000;

function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("画像を読み込めませんでした。別の写真を選んでください。"));
    };
    img.src = url;
  });
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** 画像ファイルを RGBA にする（長辺 2400px まで縮小） */
export async function decodeImageFile(file: Blob): Promise<Rgba> {
  return (await decodeImageFileWithInfo(file)).image;
}

/** decodeImageFile と同じ。元の写真の大きさも返す（開発用の確認画面で使う） */
export async function decodeImageFileWithInfo(
  file: Blob
): Promise<{ image: Rgba; sourceWidth: number; sourceHeight: number }> {
  const img = await loadImageElement(file);
  const sourceW = img.naturalWidth;
  const sourceH = img.naturalHeight;
  if (!sourceW || !sourceH) {
    throw new Error("画像の大きさを取得できませんでした。");
  }
  // ブラウザの縮小（drawImage）は細い線がかすれやすいので、原寸で取り出してから面積平均で縮小する。
  // 端末によっては大きすぎる canvas を作れないため、その場合だけ高品質設定の drawImage で縮小する。
  const fullSize = sourceW * sourceH <= FULL_DECODE_MAX_PIXELS;
  const scale = fullSize ? 1 : Math.min(1, OCR_MAX_SIDE / Math.max(sourceW, sourceH));
  const w = Math.max(1, Math.round(sourceW * scale));
  const h = Math.max(1, Math.round(sourceH * scale));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("画像を処理できませんでした。");
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  const decoded: Rgba = { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
  // canvas のメモリを早めに手放す（iOS Safari は canvas の合計サイズに上限がある）
  canvas.width = 1;
  canvas.height = 1;
  return {
    image: downscaleRgba(decoded, OCR_MAX_SIDE).img,
    sourceWidth: sourceW,
    sourceHeight: sourceH,
  };
}

/** 灰色画像を PNG の data URL にする（劣化させずに表示するため） */
export function grayToDataUrl(gray: Gray): string {
  const canvas = createCanvas(gray.width, gray.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("画像を処理できませんでした。");
  }
  const out = ctx.createImageData(gray.width, gray.height);
  for (let i = 0, j = 0; i < gray.data.length; i += 1, j += 4) {
    const v = gray.data[i];
    out.data[j] = v;
    out.data[j + 1] = v;
    out.data[j + 2] = v;
    out.data[j + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return canvas.toDataURL("image/png");
}

function rgbaToCanvas(img: Rgba, rect?: Rect): HTMLCanvasElement {
  const r = rect ?? { x: 0, y: 0, w: img.width, h: img.height };
  const canvas = createCanvas(Math.max(1, Math.round(r.w)), Math.max(1, Math.round(r.h)));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("画像を処理できませんでした。");
  }
  const full = createCanvas(img.width, img.height);
  const fullCtx = full.getContext("2d");
  if (!fullCtx) {
    throw new Error("画像を処理できませんでした。");
  }
  const imageData = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  fullCtx.putImageData(imageData, 0, 0);
  ctx.drawImage(full, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** RGBA（またはその一部）を、表示用の data URL にする */
export function rgbaToDataUrl(img: Rgba, rect?: Rect, quality = 0.85): string {
  return rgbaToCanvas(img, rect).toDataURL("image/jpeg", quality);
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("画像を圧縮できませんでした。"))),
      "image/jpeg",
      quality
    );
  });
}

/** RGBA を、保存用に長辺 maxSide まで縮小した JPEG にする */
export async function rgbaToJpegBlob(img: Rgba, maxSide: number, quality = 0.82): Promise<Blob> {
  const { img: scaled } = downscaleRgba(img, maxSide);
  return canvasToJpeg(rgbaToCanvas(scaled), quality);
}

/** 画像ファイル（元の写真）を、保存用に長辺 maxSide まで縮小した JPEG にする */
export async function fileToJpegBlob(file: Blob, maxSide: number, quality = 0.82): Promise<Blob> {
  const img = await loadImageElement(file);
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = createCanvas(
    Math.max(1, Math.round(img.naturalWidth * scale)),
    Math.max(1, Math.round(img.naturalHeight * scale))
  );
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("画像を処理できませんでした。");
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvasToJpeg(canvas, quality);
}
