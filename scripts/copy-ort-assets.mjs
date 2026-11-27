/**
 * onnxruntime-web の実行ファイル（WASM）を public/ort/ にコピーする。
 * ブラウザの紙スキャン（PaddleOCR）が /ort/ から読み込む。
 * public/ort はコミットしてあり（ビルド設定に依存せず配信できるように）、
 * dev / build の前に、インストール済みのバージョンに合わせて更新される。
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "onnxruntime-web", "dist");
const to = join(root, "public", "ort");
const files = [
  "ort.wasm.min.mjs",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
];

if (!existsSync(from)) {
  console.warn("[copy-ort-assets] onnxruntime-web が見つかりません。npm install を実行してください。");
  process.exit(0);
}
mkdirSync(to, { recursive: true });
for (const file of files) {
  copyFileSync(join(from, file), join(to, file));
}
console.log(`[copy-ort-assets] ${files.length} files -> public/ort`);
