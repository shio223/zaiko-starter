"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { LayoutLines } from "@/lib/ocr/slip-layout";

type Props = {
  /** 傾き・ゆがみを補正した用紙の画像（表示用） */
  imageUrl: string;
  width: number;
  height: number;
  lines: LayoutLines;
  /** 「自動検出の位置に戻す」「標準の位置に戻す」 */
  autoLines: LayoutLines;
  defaultLines: LayoutLines;
  busy?: boolean;
  onApply: (lines: LayoutLines) => void;
  onCancel: () => void;
};

type Target =
  | { kind: "row"; index: number }
  | { kind: "col"; name: "left" | "label" | "dateEnd" | "right" };

const ROW_NAMES = ["日付", "依頼者", "出頭先", "作業"];
const HIT_PX = 22;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** 指やペンが要素の外に出ても、ドラッグを続けられるようにする（対応していない環境では何もしない） */
function capturePointer(event: PointerEvent): void {
  try {
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  } catch {
    // 取得できなくても、ドラッグ自体は動く
  }
}

/**
 * 補正後の用紙の画像の上で、表の罫線（横5本・縦4本）をドラッグして、
 * 日付・依頼者・出頭先・作業の各欄の切り出し範囲を直す。
 */
export function SlipLayoutEditor({
  imageUrl,
  width,
  height,
  lines,
  autoLines,
  defaultLines,
  busy = false,
  onApply,
  onCancel,
}: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [current, setCurrent] = useState<LayoutLines>(lines);
  const [displayWidth, setDisplayWidth] = useState(0);
  const target = useRef<Target | null>(null);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) {
      return;
    }
    const update = () => setDisplayWidth(el.getBoundingClientRect().width);
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const unit = displayWidth > 0 ? width / displayWidth : width / 360;
  const hit = HIT_PX * unit;
  const minGapY = height * 0.04;
  const minGapX = width * 0.03;

  const pointOf = (event: PointerEvent) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) {
      return { x: 0, y: 0 };
    }
    return {
      x: ((event.clientX - rect.left) / rect.width) * width,
      y: ((event.clientY - rect.top) / rect.height) * height,
    };
  };

  const move = (event: PointerEvent) => {
    const t = target.current;
    if (!t) {
      return;
    }
    const p = pointOf(event);
    setCurrent((cur) => {
      if (t.kind === "row") {
        const rows = [...cur.rows];
        const lo = t.index === 0 ? 0 : rows[t.index - 1] + minGapY;
        const hi = t.index === rows.length - 1 ? height - 1 : rows[t.index + 1] - minGapY;
        rows[t.index] = Math.round(clamp(p.y, lo, hi));
        return { ...cur, rows };
      }
      const order: ("left" | "label" | "dateEnd" | "right")[] = ["left", "label", "dateEnd", "right"];
      const i = order.indexOf(t.name);
      const lo = i === 0 ? 0 : cur[order[i - 1]] + minGapX;
      const hi = i === order.length - 1 ? width - 1 : cur[order[i + 1]] - minGapX;
      return { ...cur, [t.name]: Math.round(clamp(p.x, lo, hi)) };
    });
  };

  const start = (t: Target) => (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    capturePointer(event);
    target.current = t;
  };
  const end = () => {
    target.current = null;
  };

  const top = current.rows[0];
  const bottom = current.rows[current.rows.length - 1];
  const dateBottom = current.rows[1];
  const stroke = 3 * unit;

  const vLine = (name: "left" | "label" | "dateEnd" | "right", y0: number, y1: number, color: string) => (
    <g key={name} style={{ cursor: "ew-resize" }} onPointerDown={start({ kind: "col", name })}>
      <line x1={current[name]} y1={y0} x2={current[name]} y2={y1} stroke={color} strokeWidth={stroke} />
      <line x1={current[name]} y1={y0} x2={current[name]} y2={y1} stroke="transparent" strokeWidth={hit * 2} />
      <circle cx={current[name]} cy={(y0 + y1) / 2} r={9 * unit} fill={color} stroke="#fff" strokeWidth={2 * unit} />
    </g>
  );

  return (
    <div className="space-y-3">
      <p className="text-lg text-slate-700">
        <span className="font-bold">罫線の位置</span>
        を、用紙の実際の線に合わせてください。横線は上下に、縦線は左右にドラッグします。
        日付・依頼者・出頭先・作業の各欄は、この線で囲まれた範囲を読み取ります。
      </p>
      <div
        className="relative mx-auto w-full max-w-4xl select-none overflow-hidden rounded-xl border-2 border-slate-300 bg-slate-100"
        style={{ aspectRatio: `${width} / ${height}` }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内で作った画像（data URL）を表示するため next/image は使えない */}
        <img
          src={imageUrl}
          alt="補正後の用紙"
          className="pointer-events-none absolute inset-0 h-full w-full"
          draggable={false}
        />
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          className="absolute inset-0 h-full w-full"
          style={{ touchAction: "none" }}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          {current.rows.slice(0, 4).map((y, i) => (
            <text
              key={ROW_NAMES[i]}
              x={current.left + 8 * unit}
              y={y + 20 * unit}
              fontSize={15 * unit}
              fontWeight={700}
              fill="#1d4ed8"
              stroke="#fff"
              strokeWidth={3 * unit}
              paintOrder="stroke"
            >
              {ROW_NAMES[i]}
            </text>
          ))}
          {current.rows.map((y, i) => (
            <g key={i} style={{ cursor: "ns-resize" }} onPointerDown={start({ kind: "row", index: i })}>
              <line x1={0} y1={y} x2={width} y2={y} stroke="#2563eb" strokeWidth={stroke} />
              <line x1={0} y1={y} x2={width} y2={y} stroke="transparent" strokeWidth={hit * 2} />
              <circle cx={width * 0.5} cy={y} r={9 * unit} fill="#2563eb" stroke="#fff" strokeWidth={2 * unit} />
            </g>
          ))}
          {vLine("left", top, bottom, "#059669")}
          {vLine("label", top, bottom, "#059669")}
          {vLine("dateEnd", top, dateBottom, "#d97706")}
          {vLine("right", top, bottom, "#059669")}
        </svg>
      </div>
      <p className="text-base text-slate-600">
        青の横線：行の区切り（上から 日付・依頼者・出頭先・作業）／緑の縦線：表の左端・項目名の右・表の右端／橙の縦線：日付欄の右端（検収印の欄を除く）
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => onApply(current)}
          className="min-h-14 rounded-xl bg-emerald-700 px-6 text-xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
        >
          {busy ? "読み取り中…" : "この罫線で読み取り直す"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setCurrent(autoLines)}
          className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          自動検出の位置に戻す
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setCurrent(defaultLines)}
          className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          標準の位置に戻す
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          キャンセル
        </button>
      </div>
    </div>
  );
}
