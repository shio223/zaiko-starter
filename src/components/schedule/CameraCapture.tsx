"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

type CameraCaptureProps = {
  /** 撮影した写真（1枚以上）を読み取りへ渡す */
  onDone: (files: File[]) => void;
  onCancel: () => void;
  /** カメラを使えないとき、端末標準のカメラ（ファイル選択）で撮影する */
  onUseNativeCamera: () => void;
};

/** ガイド枠：写真の横幅に対する用紙の幅（少し離れて撮った方が読み取りやすい） */
const GUIDE_WIDTH_RATIO = 0.45;
/** ガイド枠の縦横比（用紙は横長、高さ ≒ 幅の半分） */
const GUIDE_ASPECT = 2;

type Shot = { file: File; url: string };

type ImageCaptureLike = { takePhoto: () => Promise<Blob> };
type ImageCaptureCtor = new (track: MediaStreamTrack) => ImageCaptureLike;

export function canUseInAppCamera(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
}

/**
 * 赤いガイド枠つきの撮影画面。枠は CSS で重ねるだけで、撮影中の文字認識などはしない。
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
          width: { ideal: 3840 },
          height: { ideal: 2160 },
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
      let blob: Blob | null = null;
      const Ctor = (window as unknown as { ImageCapture?: ImageCaptureCtor }).ImageCapture;
      if (Ctor) {
        blob = await new Ctor(track).takePhoto().catch(() => null);
      }
      if (!blob) {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d")?.drawImage(video, 0, 0);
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

  const guideW = frame ? frame.w * GUIDE_WIDTH_RATIO : 0;
  const guideH = Math.min(guideW / GUIDE_ASPECT, frame ? frame.h * 0.9 : 0);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label="カメラで撮影">
      <p className="px-4 py-3 text-center text-lg font-bold sm:text-xl">
        用紙を<span className="text-red-400">赤い枠</span>に合わせてください（四隅が枠の中に入るように、少し離れて）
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
              className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-sm border-4 border-red-500 shadow-[0_0_0_9999px_rgba(0,0,0,0.3)]"
              style={{ width: guideW, height: guideH }}
            />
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
        <div className="flex gap-2 overflow-x-auto px-4 pt-3">
          {shots.map((shot, index) => (
            <div key={shot.url} className="relative shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element -- 撮影直後のローカル画像 */}
              <img src={shot.url} alt={`${index + 1}枚目`} className="h-16 w-auto rounded border border-white/40" />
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

      <div className="flex items-center justify-between gap-3 px-4 py-4">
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
          className="min-h-14 rounded-xl bg-emerald-600 px-4 text-lg font-bold disabled:opacity-40"
        >
          読み取る（{shots.length}枚）
        </button>
      </div>
    </div>
  );
}
