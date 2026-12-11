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

/** 読取結果を品番文字列として正規化（数値化しない） */
export function normalizeScannedPartNumber(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
}

export type LiveScanControls = {
  stop: () => void;
  isTorchSupported: () => boolean;
  setTorch: (on: boolean) => Promise<boolean>;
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

/**
 * 背面カメラで連続デコード。controls.stop() でストリーム停止。
 */
export async function startLiveBarcodeScan(
  videoElement: HTMLVideoElement,
  onResult: (result: ScanDecodeResult) => void,
  onError?: (message: string) => void
): Promise<LiveScanControls> {
  const reader = await getReader();
  let stopped = false;
  let controls: { stop: () => void } | null = null;

  try {
    controls = await reader.decodeFromConstraints(
      {
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      },
      videoElement,
      (result) => {
        if (stopped || !result) return;
        const text = normalizeScannedPartNumber(result.getText());
        if (text) {
          onResult({ text, format: String(result.getBarcodeFormat()) });
        }
      }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "カメラを起動できませんでした。";
    onError?.(message);
    throw err;
  }

  return {
    stop: () => {
      stopped = true;
      const track = videoTrack(videoElement);
      if (track && trackSupportsTorch(track)) {
        void track
          .applyConstraints({
            advanced: [{ torch: false } as MediaTrackConstraintSet],
          })
          .catch(() => undefined);
      }
      try {
        controls?.stop();
      } catch {
        /* ignore */
      }
      const stream = videoElement.srcObject;
      if (stream instanceof MediaStream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      videoElement.srcObject = null;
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
}

export function canUseBarcodeCamera(): boolean {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}
