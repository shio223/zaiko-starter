/**
 * ブラウザで PaddleOCR（PP-OCRv5 mobile の文字認識モデル）を使えるようにする。
 *
 * - 実行: onnxruntime-web（WASM・CPU）。写真は端末の外へ送らない。
 * - 実行ファイル: /ort/*（scripts/copy-ort-assets.mjs が node_modules からコピー）
 * - モデル・文字辞書: /ocr/*（PaddlePaddle 公式の ONNX 変換、Apache-2.0。約 16MB）
 * - 一度読み込んだら、画面を閉じるまで使い回す。
 */
import { PpocrRecognizer, type OrtLike, type OrtSessionLike } from "./ppocr-rec";

const ORT_BASE = "/ort/";
const MODEL_URL = "/ocr/ppocrv5_mobile_rec.onnx";
const DICT_URL = "/ocr/ppocrv5_dict.txt";

type OrtRuntime = OrtLike & {
  env: {
    logLevel?: string;
    wasm: { wasmPaths?: string; numThreads?: number };
  };
  InferenceSession: {
    create(
      model: Uint8Array,
      options: { executionProviders: string[]; graphOptimizationLevel?: string }
    ): Promise<OrtSessionLike>;
  };
};

export type LoadStatus = {
  message: string;
  /** 0〜1（わかる場合のみ） */
  progress?: number;
};

let cached: Promise<PpocrRecognizer> | null = null;

async function fetchWithProgress(
  url: string,
  onProgress?: (ratio: number) => void
): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`${url} を読み込めませんでした（${response.status}）`);
  }
  const total = Number(response.headers.get("content-length") ?? 0);
  if (!response.body || !total) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    received += value.length;
    onProgress?.(Math.min(received / total, 1));
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function createRecognizer(onStatus?: (status: LoadStatus) => void): Promise<PpocrRecognizer> {
  onStatus?.({ message: "文字認識エンジンを準備しています…" });
  // Next.js のバンドルに含めず、public/ort のファイルをそのまま読み込む
  const runtimeUrl = `${ORT_BASE}ort.wasm.min.mjs`;
  const ort = (await import(/* webpackIgnore: true */ runtimeUrl)) as OrtRuntime;
  ort.env.wasm.wasmPaths = ORT_BASE;
  // スレッド共有（SharedArrayBuffer）には特別なヘッダーが必要なため、単一スレッドで動かす
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";

  onStatus?.({ message: "認識モデルを読み込んでいます…", progress: 0 });
  const [model, dictText] = await Promise.all([
    fetchWithProgress(MODEL_URL, (ratio) =>
      onStatus?.({ message: "認識モデルを読み込んでいます…", progress: ratio })
    ),
    fetch(DICT_URL, { credentials: "same-origin" }).then((r) => {
      if (!r.ok) {
        throw new Error(`文字辞書を読み込めませんでした（${r.status}）`);
      }
      return r.text();
    }),
  ]);
  const dictionary = JSON.parse(dictText) as string[];

  onStatus?.({ message: "認識モデルを初期化しています…" });
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  return new PpocrRecognizer(ort, session, dictionary);
}

/** 文字認識エンジンを読み込む（2回目以降は読み込み済みのものを返す。失敗したら次回やり直す） */
export function loadRecognizer(onStatus?: (status: LoadStatus) => void): Promise<PpocrRecognizer> {
  if (!cached) {
    cached = createRecognizer(onStatus).catch((error) => {
      cached = null;
      throw error;
    });
  }
  return cached;
}
