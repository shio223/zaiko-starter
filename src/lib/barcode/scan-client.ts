/**
 * バーコード読取（ZXing）。カメラ画面からのみ読み込むこと。
 * 品番は trim のみ。数値化しない（先頭ゼロ・記号保持）。
 */

export type ScanDecodeResult = {
  /** デコード生文字列（trim 済み・数値化なし） */
  text: string;
  format: string;
};

type BrowserMultiFormatReader = import("@zxing/browser").BrowserMultiFormatReader;

let readerPromise: Promise<BrowserMultiFormatReader> | null = null;

async function getReader(): Promise<BrowserMultiFormatReader> {
  if (!readerPromise) {
    readerPromise = (async () => {
      const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] =
        await Promise.all([import("@zxing/browser"), import("@zxing/library")]);
      const hints = new Map();
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.CODE_39,
        BarcodeFormat.CODE_128,
      ]);
      hints.set(DecodeHintType.TRY_HARDER, true);
      hints.set(DecodeHintType.ENABLE_CODE_39_EXTENDED_MODE, true);
      return new BrowserMultiFormatReader(hints, {
        delayBetweenScanSuccess: 1200,
        delayBetweenScanAttempts: 250,
      });
    })();
  }
  return readerPromise;
}

/** ライブラリだけ先に読み込む。カメラは起動しない。 */
export function preloadBarcodeScanner(): Promise<void> {
  return getReader().then(() => undefined);
}

/**
 * データ転送画面表示後の事前読み込み可否。
 * Windows 7 / Edge 83 とカメラ非対応環境では読み込まない。
 */
export function shouldPreloadBarcodeScanner(): boolean {
  if (typeof navigator === "undefined") return false;
  if (!navigator.mediaDevices?.getUserMedia) return false;
  const ua = navigator.userAgent || "";
  if (/Windows NT 6\.1/.test(ua)) return false;
  if (/MSIE |Trident\//.test(ua)) return false;
  const edge = /(?:Edg|Edge)\/(\d+)/.exec(ua);
  if (edge && Number(edge[1]) <= 83) return false;
  return true;
}

/** 読取結果を品番文字列として正規化（数値化しない） */
export function normalizeScannedPartNumber(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
}

export type LiveScanControls = {
  stop: () => void;
  pause: () => void;
  resume: () => void;
  isTorchSupported: () => boolean;
  setTorch: (on: boolean) => Promise<boolean>;
};

const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 1280 },
    height: { ideal: 720 },
  },
};

function videoTrack(videoElement: HTMLVideoElement): MediaStreamTrack | null {
  const stream = videoElement.srcObject;
  if (!(stream instanceof MediaStream)) return null;
  return stream.getVideoTracks()[0] ?? null;
}

function trackSupportsTorch(track: MediaStreamTrack | null): boolean {
  if (!track || typeof track.getCapabilities !== "function") return false;
  try {
    const caps = track.getCapabilities() as MediaTrackCapabilities & {
      torch?: boolean;
    };
    return Boolean(caps.torch);
  } catch {
    return false;
  }
}

function streamIsLive(stream: MediaStream | null): boolean {
  if (!stream) return false;
  return stream.getVideoTracks().some((track) => track.readyState === "live");
}

async function playPreview(videoElement: HTMLVideoElement): Promise<void> {
  videoElement.muted = true;
  videoElement.playsInline = true;
  videoElement.setAttribute("playsinline", "true");
  videoElement.setAttribute("webkit-playsinline", "true");
  try {
    await videoElement.play();
  } catch {
    /* 自動再生が拒否されても、後続フレームで読取を続ける */
  }
  if (videoElement.videoWidth > 0) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      videoElement.removeEventListener("loadeddata", done);
      resolve();
    };
    videoElement.addEventListener("loadeddata", done);
    window.setTimeout(done, 1200);
  });
}

/**
 * 背面カメラの連続デコード。
 * ライブラリ読み込みとカメラ取得を並行し、pause/resume ではストリームを維持する。
 * stop() でストリームを停止する。
 */
export async function startLiveBarcodeScan(
  videoElement: HTMLVideoElement,
  onResult: (result: ScanDecodeResult) => void,
  onError?: (message: string) => void
): Promise<LiveScanControls> {
  let stopped = false;
  let paused = false;
  let stream: MediaStream | null = null;
  let reader: BrowserMultiFormatReader | null = null;
  let scanControls: { stop: () => void } | null = null;
  const resultHandler = onResult;

  const stopTracks = (target: MediaStream | null) => {
    if (!target) return;
    target.getTracks().forEach((track) => track.stop());
  };

  const stopDecodeLoop = () => {
    try {
      scanControls?.stop();
    } catch {
      /* ignore */
    }
    scanControls = null;
  };

  const beginDecodeLoop = () => {
    if (stopped || paused || !reader || !streamIsLive(stream)) return;
    stopDecodeLoop();
    scanControls = reader.scan(videoElement, (result) => {
      if (stopped || paused || !result) return;
      const text = normalizeScannedPartNumber(result.getText());
      if (text) {
        resultHandler({ text, format: String(result.getBarcodeFormat()) });
      }
    });
  };

  const readerReady = getReader();
  let acquired: MediaStream | null = null;
  const opened = navigator.mediaDevices
    .getUserMedia(CAMERA_CONSTRAINTS)
    .then((mediaStream) => {
      acquired = mediaStream;
      return mediaStream;
    });
  try {
    const [loadedReader, mediaStream] = await Promise.all([readerReady, opened]);
    reader = loadedReader;
    acquired = mediaStream;
  } catch (err) {
    try {
      const late = acquired ?? (await opened);
      late.getTracks().forEach((track) => track.stop());
    } catch {
      /* カメラ取得自体が失敗した場合 */
    }
    const message =
      err instanceof Error ? err.message : "カメラを起動できませんでした。";
    onError?.(message);
    throw err;
  }

  if (stopped) {
    stopTracks(acquired);
    throw new Error("カメラを起動できませんでした。");
  }

  stream = acquired;
  if (!stream) {
    throw new Error("カメラを起動できませんでした。");
  }
  videoElement.srcObject = stream;
  await playPreview(videoElement);
  if (stopped) {
    stopTracks(stream);
    videoElement.srcObject = null;
    throw new Error("カメラを起動できませんでした。");
  }
  beginDecodeLoop();

  const controls: LiveScanControls = {
    stop: () => {
      stopped = true;
      paused = true;
      stopDecodeLoop();
      const track = videoTrack(videoElement);
      if (track && trackSupportsTorch(track)) {
        void track
          .applyConstraints({
            advanced: [{ torch: false } as MediaTrackConstraintSet],
          })
          .catch(() => undefined);
      }
      stopTracks(stream);
      const attached = videoElement.srcObject;
      if (attached instanceof MediaStream && attached !== stream) {
        stopTracks(attached);
      }
      stream = null;
      videoElement.srcObject = null;
    },
    pause: () => {
      if (stopped) return;
      paused = true;
      stopDecodeLoop();
    },
    resume: () => {
      if (stopped) return;
      paused = false;
      if (!streamIsLive(stream)) return;
      if (videoElement.srcObject !== stream && stream) {
        videoElement.srcObject = stream;
      }
      void playPreview(videoElement).then(() => {
        if (!stopped && !paused) beginDecodeLoop();
      });
    },
    isTorchSupported: () => trackSupportsTorch(videoTrack(videoElement)),
    setTorch: async (on: boolean) => {
      const track = videoTrack(videoElement);
      if (!track || !trackSupportsTorch(track)) return false;
      try {
        await track.applyConstraints({
          advanced: [{ torch: on } as MediaTrackConstraintSet],
        });
        return true;
      } catch {
        return false;
      }
    },
  };

  return controls;
}

export function canUseBarcodeCamera(): boolean {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}
