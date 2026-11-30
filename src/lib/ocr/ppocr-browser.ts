/**
 * ブラウザで文字認識モデルを使えるようにする。
 *
 * - 日付・赤文字: PP-OCRv5 mobile（PaddlePaddle 公式の ONNX 変換、Apache-2.0。約 16MB）
 * - 依頼者・出頭先・作業: NDLOCR-Lite の PARSeq（国立国会図書館、CC BY 4.0。8 ビット量子化で約 19MB）
 * - 実行: onnxruntime-web（WASM・CPU）。写真は端末の外へ送らない。
 * - 実行ファイル: /ort/*（scripts/copy-ort-assets.mjs が node_modules からコピー）
 * - モデル・文字一覧: /ocr/*
 * - 一度読み込んだら、画面を閉じるまで使い回す。
 */
import { ParseqRecognizer } from "./parseq-rec";
import { PpocrRecognizer, type OrtLike, type OrtSessionLike } from "./ppocr-rec";

const ORT_BASE = "/ort/";
const PP_MODEL_URL = "/ocr/ppocrv5_mobile_rec.onnx";
const PP_DICT_URL = "/ocr/ppocrv5_dict.txt";
const NDL_MODEL_URL = "/ocr/ndlocr_parseq30_int8.onnx";
const NDL_CHARSET_URL = "/ocr/ndlocr_charset.json";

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

export type Recognizers = {
  /** 日付・赤文字用 */
  recognizer: PpocrRecognizer;
  /** 依頼者・出頭先・作業用 */
  textRecognizer: ParseqRecognizer;
};

let cached: Promise<Recognizers> | null = null;

async function fetchWithProgress(
  url: string,
  onProgress?: (received: number, total: number) => void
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
    onProgress?.(received, total);
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function fetchJson<T>(url: string, label: string): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`${label}を読み込めませんでした（${response.status}）`);
  }
  return JSON.parse(await response.text()) as T;
}

async function createRecognizers(onStatus?: (status: LoadStatus) => void): Promise<Recognizers> {
  onStatus?.({ message: "文字認識エンジンを準備しています…" });
  // Next.js のバンドルに含めず、public/ort のファイルをそのまま読み込む
  const runtimeUrl = `${ORT_BASE}ort.wasm.min.mjs`;
  const ort = (await import(/* webpackIgnore: true */ runtimeUrl)) as OrtRuntime;
  ort.env.wasm.wasmPaths = ORT_BASE;
  // スレッド共有（SharedArrayBuffer）には特別なヘッダーが必要なため、単一スレッドで動かす
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";

  // 2つのモデルをまとめて読み込み、進み具合は合計で表示する
  const progress = new Map<string, { received: number; total: number }>();
  const report = (url: string) => (received: number, total: number) => {
    progress.set(url, { received, total });
    let sumReceived = 0;
    let sumTotal = 0;
    for (const p of progress.values()) {
      sumReceived += p.received;
      sumTotal += p.total;
    }
    onStatus?.({
      message: "認識モデルを読み込んでいます…",
      progress: sumTotal ? Math.min(sumReceived / sumTotal, 1) : undefined,
    });
  };
  onStatus?.({ message: "認識モデルを読み込んでいます…", progress: 0 });
  const [ppModel, ppDict, ndlModel, ndlCharset] = await Promise.all([
    fetchWithProgress(PP_MODEL_URL, report(PP_MODEL_URL)),
    fetchJson<string[]>(PP_DICT_URL, "文字辞書"),
    fetchWithProgress(NDL_MODEL_URL, report(NDL_MODEL_URL)),
    fetchJson<string[]>(NDL_CHARSET_URL, "文字一覧"),
  ]);

  onStatus?.({ message: "認識モデルを初期化しています…" });
  const options = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
  const ppSession = await ort.InferenceSession.create(ppModel, options);
  const ndlSession = await ort.InferenceSession.create(ndlModel, options);
  return {
    recognizer: new PpocrRecognizer(ort, ppSession, ppDict),
    textRecognizer: new ParseqRecognizer(ort, ndlSession, ndlCharset),
  };
}

/** 文字認識エンジンを読み込む（2回目以降は読み込み済みのものを返す。失敗したら次回やり直す） */
export function loadRecognizers(onStatus?: (status: LoadStatus) => void): Promise<Recognizers> {
  if (!cached) {
    cached = createRecognizers(onStatus).catch((error) => {
      cached = null;
      throw error;
    });
  }
  return cached;
}
