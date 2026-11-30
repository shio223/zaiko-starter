"use client";

import { useMemo, useState } from "react";
import { grayToDataUrl, rgbaToDataUrl } from "@/lib/ocr/browser-image";
import type { DebugField, ScannedSlip } from "@/lib/ocr/scan-engine";

export type PhotoDebugInfo = {
  sourceWidth: number;
  sourceHeight: number;
  decodedWidth: number;
  decodedHeight: number;
  fileType: string;
  fileSize: number;
  detectionMethod: "grid" | "paper" | "whole" | "none";
  /** 検証に通らず、読み取りを実行しなかった候補 */
  rejected?: { source: "grid" | "paper" | "whole"; areaRatio: number; problems: string[] }[];
};

const FIELD_LABEL: Record<DebugField, string> = {
  date: "日付",
  red: "赤文字",
  requester: "依頼者",
  site: "出頭先",
  work: "作業",
};

const METHOD_LABEL: Record<PhotoDebugInfo["detectionMethod"], string> = {
  grid: "罫線の格子",
  paper: "紙の色（罫線の格子が見つからなかった）",
  whole: "写真全体（用紙を検出できなかった）",
  none: "自動では確定できなかった（手動で範囲を指定）",
};

/**
 * 開発環境だけで表示する、文字認識に実際に渡した画像の確認用パネル。
 * 罫線・項目の枠の位置と、項目ごとの切り出し画像（補正前・補正後）と認識結果を並べる。
 */
export function PaperScanDebugPanel({ scan, photo }: { scan: ScannedSlip; photo: PhotoDebugInfo }) {
  const [open, setOpen] = useState(false);
  const debug = scan.debug;

  const images = useMemo(() => {
    if (!open || !debug) {
      return null;
    }
    return {
      ocrImage: rgbaToDataUrl(debug.ocrImage, undefined, 0.9),
      crops: debug.crops.map((c) => grayToDataUrl(c.image)),
    };
  }, [open, debug]);

  if (!debug) {
    return null;
  }
  const { width: w, height: h } = debug.ocrImage;
  const lines = debug.lines;
  const scale = Math.min(1, photo.decodedWidth / photo.sourceWidth);

  return (
    <div className="mt-4 rounded-xl border-2 border-dashed border-violet-400 bg-violet-50/60 p-3 text-sm text-slate-800">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="rounded-lg border border-violet-400 bg-white px-3 py-1.5 font-bold text-violet-900"
      >
        {open ? "▼" : "▶"} 開発用：文字認識に渡した画像を確認
      </button>
      {open && images && (
        <div className="mt-3 space-y-3">
          <ul className="space-y-0.5">
            <li>
              元の写真：{photo.sourceWidth}×{photo.sourceHeight}（{photo.fileType || "不明"}・
              {(photo.fileSize / 1024 / 1024).toFixed(2)}MB）→ 解析用：{photo.decodedWidth}×{photo.decodedHeight}
              （縮小率 {(scale * 100).toFixed(0)}%・再圧縮なし）
            </li>
            <li>用紙の見つけ方：{scan.manual ? "手動で指定" : METHOD_LABEL[photo.detectionMethod]}</li>
            <li>
              枠の位置の検証：{scan.layoutVerified ? "項目名で確認できた（または手動指定）" : "確認できていない"}
            </li>
            {photo.rejected?.map((r, i) => (
              <li key={i} className="text-red-800">
                不採用の候補（{r.source}・写真の{(r.areaRatio * 100).toFixed(0)}%）：{r.problems.join(" ")}
              </li>
            ))}
            <li>
              補正後の用紙：{w}×{h} ／ 罫線から枠を決定：{scan.fromLines ? "できた" : "できなかった（標準の位置）"}
            </li>
            <li>
              横罫線 y={lines.rows.join(", ")} ／ 縦罫線 左={lines.left} 項目名={lines.label} 日付欄の右={lines.dateEnd} 右=
              {lines.right}
            </li>
            <li>
              空欄判定（暗い画素の割合、1% 未満は空欄）：
              {Object.entries(debug.darkRatio)
                .map(([k, v]) => `${FIELD_LABEL[k as DebugField]} ${(Number(v) * 100).toFixed(2)}%`)
                .join(" ／ ")}
            </li>
          </ul>

          <div>
            <p className="mb-1 font-bold">罫線を消した用紙画像と項目の枠（緑＝横罫線、青＝縦罫線、赤＝切り出し範囲）</p>
            <div className="relative overflow-hidden rounded border border-slate-300 bg-white">
              {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内で作った画像（data URL） */}
              <img src={images.ocrImage} alt="罫線を消した用紙画像" className="block h-auto w-full" />
              <svg viewBox={`0 0 ${w} ${h}`} className="absolute inset-0 h-full w-full" aria-hidden="true">
                {lines.rows.map((y) => (
                  <line key={`r${y}`} x1={0} x2={w} y1={y} y2={y} stroke="#16a34a" strokeWidth={3} />
                ))}
                {[lines.left, lines.label, lines.right].map((x) => (
                  <line key={`v${x}`} x1={x} x2={x} y1={0} y2={h} stroke="#2563eb" strokeWidth={3} />
                ))}
                <line
                  x1={lines.dateEnd}
                  x2={lines.dateEnd}
                  y1={lines.rows[0]}
                  y2={lines.rows[1]}
                  stroke="#2563eb"
                  strokeWidth={3}
                />
                {Object.entries(scan.cells).map(([k, r]) => (
                  <rect
                    key={k}
                    x={r.x}
                    y={r.y}
                    width={r.w}
                    height={r.h}
                    fill="none"
                    stroke="#dc2626"
                    strokeWidth={2}
                    strokeDasharray="8 6"
                  />
                ))}
              </svg>
            </div>
          </div>

          <div>
            <p className="mb-1 font-bold">文字認識に渡した画像（実寸に近い大きさ）と結果</p>
            <div className="overflow-x-auto">
              <table className="min-w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-300">
                    <th className="px-2 py-1">項目</th>
                    <th className="px-2 py-1">画像</th>
                    <th className="px-2 py-1">モデル・画像の種類</th>
                    <th className="px-2 py-1">認識結果</th>
                    <th className="px-2 py-1">自信度</th>
                    <th className="px-2 py-1">扱い</th>
                  </tr>
                </thead>
                <tbody>
                  {debug.crops.map((c, i) => (
                    <tr
                      key={i}
                      className={`border-b border-slate-200 align-top ${c.comparison ? "bg-slate-100 text-slate-500" : ""}`}
                    >
                      <td className="px-2 py-1 font-bold">{FIELD_LABEL[c.field]}</td>
                      <td className="px-2 py-1">
                        {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内で作った画像（data URL） */}
                        <img
                          src={images.crops[i]}
                          alt=""
                          className="h-auto max-h-24 max-w-[28rem] border border-slate-300 bg-white"
                        />
                        <span className="text-xs text-slate-500">
                          {c.image.width}×{c.image.height}
                        </span>
                      </td>
                      <td className="px-2 py-1">
                        {c.engine}
                        <br />
                        {c.variant}
                      </td>
                      <td className="px-2 py-1 text-base font-bold">{c.text || "（空）"}</td>
                      <td className="px-2 py-1">{c.confidence.toFixed(2)}</td>
                      <td className="px-2 py-1">{c.comparison ? "比較用" : c.kept ? "採用" : "ゴミとして除外"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
