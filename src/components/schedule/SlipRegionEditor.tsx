"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Quad } from "@/lib/ocr/image-ops";

type Props = {
  /** 撮影した元の写真（表示用。縮小してあってもよい） */
  photoUrl: string;
  /** 写真の大きさ。四隅の座標はこの大きさの座標で扱う */
  width: number;
  height: number;
  /** 最初の四隅（左上・右上・右下・左下） */
  quad: Quad;
  /** 「自動検出の位置に戻す」の位置。無ければボタンを出さない */
  autoQuad?: Quad;
  /** 「写真全体に戻す」の位置 */
  wholeQuad: Quad;
  busy?: boolean;
  applyLabel: string;
  onApply: (quad: Quad) => void;
  onCancel?: () => void;
};

const CORNER_NAMES = ["左上", "右上", "右下", "左下"];
const HANDLE_PX = 26;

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

/** 四角形が凸（ねじれていない）で、ある程度の広さがあるか */
function isValidQuad(q: Quad, width: number, height: number): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const s = Math.sign(cross);
    if (s === 0) {
      return false;
    }
    if (sign === 0) {
      sign = s;
    } else if (s !== sign) {
      return false;
    }
  }
  let area = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2 >= width * height * 0.02;
}

/**
 * 撮影した写真の上で、用紙の四隅を指・ペン・マウスで動かして読み取る範囲を決める。
 * 四隅の点をドラッグするか、枠の中をドラッグすると全体が動く。点を選んで矢印キーでも微調整できる。
 */
export function SlipRegionEditor({
  photoUrl,
  width,
  height,
  quad,
  autoQuad,
  wholeQuad,
  busy = false,
  applyLabel,
  onApply,
  onCancel,
}: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [points, setPoints] = useState<Quad>(quad);
  const [displayWidth, setDisplayWidth] = useState(0);
  const drag = useRef<
    | { kind: "corner"; index: number }
    | { kind: "move"; start: { x: number; y: number }; origin: Quad }
    | null
  >(null);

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

  // 画面上でちょうど HANDLE_PX になる大きさ（写真の座標での半径）
  const unit = displayWidth > 0 ? width / displayWidth : width / 360;
  const radius = HANDLE_PX * unit;
  const valid = useMemo(() => isValidQuad(points, width, height), [points, width, height]);

  const toPhoto = (event: PointerEvent): { x: number; y: number } => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) {
      return { x: 0, y: 0 };
    }
    return {
      x: clamp(((event.clientX - rect.left) / rect.width) * width, 0, width),
      y: clamp(((event.clientY - rect.top) / rect.height) * height, 0, height),
    };
  };

  const onMove = (event: PointerEvent) => {
    const d = drag.current;
    if (!d) {
      return;
    }
    const p = toPhoto(event);
    if (d.kind === "corner") {
      setPoints((cur) => cur.map((q, i) => (i === d.index ? p : q)) as Quad);
    } else {
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      const minX = Math.min(...d.origin.map((q) => q.x));
      const maxX = Math.max(...d.origin.map((q) => q.x));
      const minY = Math.min(...d.origin.map((q) => q.y));
      const maxY = Math.max(...d.origin.map((q) => q.y));
      const cx = clamp(dx, -minX, width - maxX);
      const cy = clamp(dy, -minY, height - maxY);
      setPoints(d.origin.map((q) => ({ x: q.x + cx, y: q.y + cy })) as Quad);
    }
  };

  const startCorner = (index: number) => (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    capturePointer(event);
    drag.current = { kind: "corner", index };
  };

  const startMove = (event: PointerEvent) => {
    event.preventDefault();
    capturePointer(event);
    drag.current = { kind: "move", start: toPhoto(event), origin: points };
  };

  const endDrag = () => {
    drag.current = null;
  };

  const onKey = (index: number) => (event: KeyboardEvent) => {
    const step = (event.shiftKey ? 0.2 : 1) * (width / 200);
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const d = delta[event.key];
    if (!d) {
      return;
    }
    event.preventDefault();
    setPoints(
      (cur) =>
        cur.map((q, i) =>
          i === index ? { x: clamp(q.x + d[0], 0, width), y: clamp(q.y + d[1], 0, height) } : q
        ) as Quad
    );
  };

  const polygon = points.map((p) => `${p.x},${p.y}`).join(" ");

  return (
    <div className="space-y-3">
      <p className="text-lg text-slate-700">
        <span className="font-bold">用紙の四隅</span>
        （表の外枠の角）に、緑の丸を合わせてください。丸をドラッグして動かします。枠の中をドラッグすると全体が動きます。
      </p>
      <div
        className="relative mx-auto w-full max-w-3xl select-none overflow-hidden rounded-xl border-2 border-slate-300 bg-slate-100"
        style={{ aspectRatio: `${width} / ${height}` }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内で作った画像（data URL）を表示するため next/image は使えない */}
        <img
          src={photoUrl}
          alt="撮影した写真"
          className="pointer-events-none absolute inset-0 h-full w-full"
          draggable={false}
        />
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          className="absolute inset-0 h-full w-full"
          style={{ touchAction: "none" }}
          onPointerMove={onMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <polygon
            points={polygon}
            fill="rgba(5,150,105,0.12)"
            stroke={valid ? "#059669" : "#dc2626"}
            strokeWidth={3 * unit}
            strokeLinejoin="round"
            style={{ cursor: "move" }}
            onPointerDown={startMove}
          />
          {points.map((p, i) => (
            <g
              key={i}
              tabIndex={0}
              role="slider"
              aria-label={`${CORNER_NAMES[i]}の角（矢印キーで動かせます）`}
              aria-valuetext={`横 ${Math.round((p.x / width) * 100)}%、縦 ${Math.round((p.y / height) * 100)}%`}
              onPointerDown={startCorner(i)}
              onKeyDown={onKey(i)}
              style={{ cursor: "grab", outline: "none" }}
            >
              <circle cx={p.x} cy={p.y} r={radius} fill="rgba(5,150,105,0.18)" stroke="#047857" strokeWidth={3 * unit} />
              <circle cx={p.x} cy={p.y} r={3 * unit} fill="#047857" />
              <text
                x={p.x}
                y={p.y - radius - 4 * unit}
                textAnchor="middle"
                fontSize={14 * unit}
                fontWeight={700}
                fill="#064e3b"
                stroke="#fff"
                strokeWidth={3 * unit}
                paintOrder="stroke"
              >
                {CORNER_NAMES[i]}
              </text>
            </g>
          ))}
        </svg>
      </div>
      {!valid && (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-base font-bold text-red-800" role="alert">
          四隅の並びがねじれているか、範囲が小さすぎます。左上・右上・右下・左下の順に、用紙の角へ合わせてください。
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={busy || !valid}
          onClick={() => onApply(points)}
          className="min-h-14 rounded-xl bg-emerald-700 px-6 text-xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
        >
          {busy ? "読み取り中…" : applyLabel}
        </button>
        {autoQuad && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setPoints(autoQuad)}
            className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            自動検出の位置に戻す
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => setPoints(wholeQuad)}
          className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          写真全体に戻す
        </button>
        {onCancel && (
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            キャンセル
          </button>
        )}
      </div>
    </div>
  );
}
