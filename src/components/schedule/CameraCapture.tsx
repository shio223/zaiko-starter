"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

type CameraCaptureProps = {
  /** 撮影した写真（1枚以上）を読み取りへ渡す */
  onDone: (files: File[]) => void;
  onCancel: () => void;
  /** カメラを使えないとき、端末標準のカメラ（ファイル選択）で撮影する */
  onUseNativeCamera: () => void;
};

/** ガイド：プレビューの横幅に対するガイドの幅（用紙全体と外枠の罫線が収まる大きさ） */
const GUIDE_WIDTH_RATIO = 0.92;
/** ガイドの縦横比（高さ ÷ 幅）。実際の作業予定用紙は横長で、約 0.4〜0.5 */
const GUIDE_HEIGHT_PER_WIDTH = 0.45;
/** ガイドがプレビューの高さに占める割合の上限 */
const GUIDE_MAX_HEIGHT_RATIO = 0.92;
/** takePhoto の写真とプレビューの縦横比が、この割合以内なら同じ範囲の写真とみなす */
const PHOTO_ASPECT_TOLERANCE = 0.03;

// 画面を横向きにした小さい端末（スマートフォンの横向き）では、操作ボタンを右側に並べて、
// プレビューを縦いっぱいに使う（クラス名は Tailwind が読み取れるよう、文字列をつなげずに書く）。

type Shot = { file: File; url: string };

type ImageCaptureLike = { takePhoto: () => Promise<Blob> };
type ImageCaptureCtor = new (track: MediaStreamTrack) => ImageCaptureLike;

export function canUseInAppCamera(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
}

/** 写真の大きさ（向きの補正後）を調べる。調べられなければ null */
function readImageSize(blob: Blob): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/** 端末の takePhoto の写真が、プレビュー（映像）と同じ範囲・向きか */
async function isSameFrameAsPreview(photo: Blob, videoW: number, videoH: number): Promise<boolean> {
  const size = await readImageSize(photo);
  if (!size || !size.w || !size.h || !videoW || !videoH) {
    return false;
  }
  const ratio = size.w / size.h / (videoW / videoH);
  return Math.abs(ratio - 1) <= PHOTO_ASPECT_TOLERANCE;
}

/**
 * 四隅だけのガイドつきの撮影画面。ガイドは CSS で重ねる「目安」だけで、画像は切り取らない
 * （撮影した画像の全体を、そのまま読み取りへ渡す）。撮影中の文字認識などもしない。
 * 何枚か続けて撮影してから、まとめて読み取りへ渡す。
 */
export function CameraCapture({ onDone, onCancel, onUseNativeCamera }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [videoSize, setVideoSize] = useState<{ w: number; h: number } | null>(null);
  const [frame, setFrame] = useState<{ w: number; h: number } | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [flash, setFlash] = useState(false);
  const shotsRef = useRef<Shot[]>([]);
  shotsRef.current = shots;

  useEffect(() => {
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          // 4:3 は端末の写真と同じ範囲（16:9 だと上下が切れた映像になる端末がある）
          aspectRatio: { ideal: 4 / 3 },
          width: { ideal: 4032 },
          height: { ideal: 3024 },
        },
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          void video.play().catch(() => undefined);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        const name = err instanceof DOMException ? err.name : "";
        setError(
          name === "NotAllowedError"
            ? "カメラの使用が許可されていません。端末のカメラで撮影してください。"
            : "カメラを起動できませんでした。端末のカメラで撮影してください。"
        );
      });
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  useEffect(
    () => () => {
      shotsRef.current.forEach((s) => URL.revokeObjectURL(s.url));
    },
    []
  );

  // 映像の表示範囲（object-contain と同じ大きさ）を求め、ガイド枠を映像に合わせて重ねる
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area || !videoSize) {
      return;
    }
    const fit = () => {
      const scale = Math.min(area.clientWidth / videoSize.w, area.clientHeight / videoSize.h);
      setFrame({ w: Math.floor(videoSize.w * scale), h: Math.floor(videoSize.h * scale) });
    };
    fit();
    if (typeof ResizeObserver === "undefined") {
      fit();
      window.addEventListener("resize", fit);
      return () => window.removeEventListener("resize", fit);
    }
    const observer = new ResizeObserver(fit);
    observer.observe(area);
    return () => observer.disconnect();
  }, [videoSize]);

  const capture = useCallback(async () => {
    const video = videoRef.current;
    const track = streamRef.current?.getVideoTracks()[0];
    if (!video || !track || capturing || !video.videoWidth) {
      return;
    }
    setCapturing(true);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 150);
    try {
      // プレビューに映っている範囲をそのまま保存する（切り取り・拡大なし）。
      const videoW = video.videoWidth;
      const videoH = video.videoHeight;
      let blob: Blob | null = null;
      const Ctor = (window as unknown as { ImageCapture?: ImageCaptureCtor }).ImageCapture;
      if (Ctor) {
        // 端末の写真は高画質だが、端末によってはプレビューと範囲が違う。同じ範囲のときだけ使う
        const photo = await new Ctor(track).takePhoto().catch(() => null);
        if (photo && (await isSameFrameAsPreview(photo, videoW, videoH))) {
          blob = photo;
        }
      }
      if (!blob) {
        // 映像のコマ全体をそのまま画像にする（プレビューと同じ範囲）
        const canvas = document.createElement("canvas");
        canvas.width = videoW;
        canvas.height = videoH;
        canvas.getContext("2d")?.drawImage(video, 0, 0, videoW, videoH);
        blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      }
      if (!blob) {
        setError("撮影できませんでした。もう一度押してください。");
        return;
      }
      const file = new File([blob], `camera-${Date.now()}.jpg`, { type: blob.type || "image/jpeg" });
      setShots((current) => [...current, { file, url: URL.createObjectURL(blob) }]);
    } finally {
      setCapturing(false);
    }
  }, [capturing]);

  const removeShot = (index: number) => {
    setShots((current) => {
      URL.revokeObjectURL(current[index].url);
      return current.filter((_, i) => i !== index);
    });
  };

  // ガイド：プレビューの中央・横幅の約92%・用紙の縦横比。高さが足りないときは縦横比のまま縮める
  let guideW = frame ? frame.w * GUIDE_WIDTH_RATIO : 0;
  let guideH = guideW * GUIDE_HEIGHT_PER_WIDTH;
  if (frame && guideH > frame.h * GUIDE_MAX_HEIGHT_RATIO) {
    guideH = frame.h * GUIDE_MAX_HEIGHT_RATIO;
    guideW = guideH / GUIDE_HEIGHT_PER_WIDTH;
  }
  guideW = Math.round(guideW);
  guideH = Math.round(guideH);
  const cornerLen = Math.max(18, Math.round(Math.min(guideW * 0.1, guideH * 0.3)));

  const corner = "pointer-events-none absolute border-red-500";
  const cornerStyle = { width: cornerLen, height: cornerLen };

  return (
    <div
      className={`fixed inset-0 z-[60] flex flex-col bg-black text-white [@media(orientation:landscape)_and_(max-height:520px)]:flex-row`}
      role="dialog"
      aria-modal="true"
      aria-label="カメラで撮影"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <p className={`px-4 py-2 text-center text-base font-bold sm:text-lg [@media(orientation:landscape)_and_(max-height:520px)]:py-1 [@media(orientation:landscape)_and_(max-height:520px)]:text-sm`}>
          用紙全体を<span className="text-red-400">赤い四隅</span>に合わせて撮影
          <span className="block text-sm font-normal text-white/80 sm:text-base">
            四隅は目安です。多少はみ出しても読み取れます
          </span>
        </p>

        <div ref={areaRef} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
          <div
            className="relative overflow-hidden"
            style={frame ? { width: frame.w, height: frame.h } : { width: "100%", height: "100%" }}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              onLoadedMetadata={(e) =>
                setVideoSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })
              }
              // 端末の向きを変えたときなど、映像の大きさが変わったら枠も合わせ直す
              onResize={(e) =>
                setVideoSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })
              }
              className="h-full w-full object-contain"
            />
            {frame && (
              <div
                aria-hidden="true"
                data-testid="camera-guide"
                className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
                style={{ width: guideW, height: guideH }}
              >
                <span
                  className={`${corner} left-0 top-0 rounded-tl-sm border-l-4 border-t-4`}
                  style={cornerStyle}
                />
                <span
                  className={`${corner} right-0 top-0 rounded-tr-sm border-r-4 border-t-4`}
                  style={cornerStyle}
                />
                <span
                  className={`${corner} bottom-0 left-0 rounded-bl-sm border-b-4 border-l-4`}
                  style={cornerStyle}
                />
                <span
                  className={`${corner} bottom-0 right-0 rounded-br-sm border-b-4 border-r-4`}
                  style={cornerStyle}
                />
              </div>
            )}
            {flash && <div aria-hidden="true" className="absolute inset-0 bg-white/60" />}
          </div>
          {error && (
            <div className="absolute inset-x-4 top-4 rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-900" role="alert">
              {error}
              <button
                type="button"
                onClick={onUseNativeCamera}
                className="mt-2 block min-h-12 rounded-lg bg-red-700 px-4 text-lg text-white"
              >
                端末のカメラで撮影
              </button>
            </div>
          )}
        </div>

        {shots.length > 0 && (
          <div className={`flex gap-2 overflow-x-auto px-4 pt-2 [@media(orientation:landscape)_and_(max-height:520px)]:pt-1`}>
            {shots.map((shot, index) => (
              <div key={shot.url} className="relative shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element -- 撮影直後のローカル画像 */}
                <img src={shot.url} alt={`${index + 1}枚目`} className={`h-16 w-auto rounded border border-white/40 [@media(orientation:landscape)_and_(max-height:520px)]:h-10`} />
                <button
                  type="button"
                  onClick={() => removeShot(index)}
                  aria-label={`${index + 1}枚目を削除`}
                  className="absolute -right-2 -top-2 h-7 w-7 rounded-full bg-white text-base font-bold text-black"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div
        className={`flex items-center justify-between gap-3 px-4 py-3 [@media(orientation:landscape)_and_(max-height:520px)]:w-40 [@media(orientation:landscape)_and_(max-height:520px)]:flex-col [@media(orientation:landscape)_and_(max-height:520px)]:justify-center [@media(orientation:landscape)_and_(max-height:520px)]:gap-4 [@media(orientation:landscape)_and_(max-height:520px)]:px-3 [@media(orientation:landscape)_and_(max-height:520px)]:py-2`}
      >
        <button
          type="button"
          onClick={onCancel}
          className="min-h-14 rounded-xl border-2 border-white/70 px-4 text-lg font-bold"
        >
          やめる
        </button>
        <button
          type="button"
          onClick={() => void capture()}
          disabled={capturing || !videoSize}
          aria-label="撮影"
          className="h-20 w-20 shrink-0 rounded-full border-4 border-white bg-red-600 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => onDone(shots.map((s) => s.file))}
          disabled={shots.length === 0}
          className="min-h-14 whitespace-nowrap rounded-xl bg-emerald-600 px-4 text-lg font-bold disabled:opacity-40 [@media(orientation:landscape)_and_(max-height:520px)]:px-2 [@media(orientation:landscape)_and_(max-height:520px)]:text-base"
        >
          読み取る（{shots.length}枚）
        </button>
      </div>
    </div>
  );
}
