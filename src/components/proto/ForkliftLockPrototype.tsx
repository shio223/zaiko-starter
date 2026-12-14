"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AdminLogoTap, CompanyLogoMark } from "@/components/admin/AdminLogoTap";

type Point = {
  /** 建物画像幅に対する正規化 X（0.0〜1.0） */
  x: number;
  /** 建物画像高さに対する正規化 Y（0.0〜1.0） */
  y: number;
};

type VehicleId = "forklift" | "delivery" | "kei";

type LockPhase =
  | "idle"
  | "selected"
  | "dragging"
  | "driving"
  | "checking"
  | "returning"
  | "unlocked";

type VehicleLayout = {
  id: VehicleId;
  /** 見た目の幅（ステージ幅に対する %） */
  visualWidthPct: number;
  visualMinPx: number;
  /** 操作判定の幅・高さ（% + 下限 px。CSS max() は使わない） */
  hitWidthPct: number;
  hitHeightPct: number;
  hitMinPx: number;
  initial: Point;
  initialFacingRight: boolean;
};

/** 初期配置・見た目比率は現行デザインを維持（正解座標はサーバー側） */
const VEHICLE_LAYOUT: VehicleLayout[] = [
  {
    id: "forklift",
    visualWidthPct: 7.6,
    visualMinPx: 44,
    hitWidthPct: 10,
    hitHeightPct: 18,
    hitMinPx: 56,
    initial: { x: 0.42, y: 0.615 },
    initialFacingRight: false,
  },
  {
    id: "delivery",
    visualWidthPct: 8.8,
    visualMinPx: 48,
    hitWidthPct: 12,
    hitHeightPct: 12,
    hitMinPx: 56,
    initial: { x: 0.728, y: 0.648 },
    initialFacingRight: false,
  },
  {
    id: "kei",
    visualWidthPct: 3.3,
    visualMinPx: 28,
    hitWidthPct: 8,
    hitHeightPct: 14,
    hitMinPx: 56,
    initial: { x: 0.844, y: 0.292 },
    initialFacingRight: false,
  },
];

const VEHICLE_FILES: Record<VehicleId, string> = {
  forklift: "forklift.png",
  delivery: "delivery-truck.svg",
  kei: "kei-truck.svg",
};

/** 画面外へ出ないように余白を制限 */
const BOUNDS = {
  minX: 0.06,
  maxX: 0.94,
  minY: 0.1,
  maxY: 0.88,
} as const;

const STAGE_ASPECT = 2; // width / height
const STAGE_CHROME_RESERVE_PX = 185;
const STAGE_CHROME_RESERVE_MOBILE_PX = 140;
const STAGE_MAX_WIDTH_PX = 1140;
const STAGE_MIN_WIDTH_PX = 280;
/** スマホ（短い辺）ではステージと車両を大きくする */
const MOBILE_SHORTEST_MAX = 640;

const TAP_MOVE_THRESHOLD_PX = 8;
const DRIVE_DURATION_MS = 420;
const RETURN_DURATION_MS = 380;

const LOCK_FONT =
  '"Hiragino Maru Gothic ProN", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif';

const WRONG_MESSAGE = "もう一度、いつもの位置に戻してください。";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function initialPositions(): Record<VehicleId, Point> {
  return {
    forklift: { ...VEHICLE_LAYOUT[0]!.initial },
    delivery: { ...VEHICLE_LAYOUT[1]!.initial },
    kei: { ...VEHICLE_LAYOUT[2]!.initial },
  };
}

function initialFacing(): Record<VehicleId, boolean> {
  return {
    forklift: VEHICLE_LAYOUT[0]!.initialFacingRight,
    delivery: VEHICLE_LAYOUT[1]!.initialFacingRight,
    kei: VEHICLE_LAYOUT[2]!.initialFacingRight,
  };
}

function supportsPointerEvents(): boolean {
  return typeof window !== "undefined" && "PointerEvent" in window;
}

function supportsDvh(): boolean {
  try {
    return typeof CSS !== "undefined" && CSS.supports("height", "100dvh");
  } catch {
    return false;
  }
}

function viewportSize(): { width: number; height: number } {
  const width =
    window.innerWidth ||
    document.documentElement.clientWidth ||
    document.body.clientWidth ||
    1024;
  const height =
    window.innerHeight ||
    document.documentElement.clientHeight ||
    document.body.clientHeight ||
    768;
  return { width, height };
}

function isMobileLockLayout(): boolean {
  const { width: vw, height: vh } = viewportSize();
  const shortest = Math.min(vw, vh);
  if (shortest <= MOBILE_SHORTEST_MAX) return true;
  try {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches &&
      shortest <= 900
    );
  } catch {
    return false;
  }
}

/** CSS min()/max()/dvh/aspect-ratio に依存しないステージ寸法 */
function computeStageSize(): { width: number; height: number; mobile: boolean } {
  const { width: vw, height: vh } = viewportSize();
  const mobile = isMobileLockLayout();
  // スマホは左右余白を最小にして幅を最大限使う。PC/iPad は従来どおり。
  const sidePad = mobile ? 8 : 40;
  const chrome = mobile ? STAGE_CHROME_RESERVE_MOBILE_PX : STAGE_CHROME_RESERVE_PX;
  const byViewport = vw - sidePad;
  const byHeight = (vh - chrome) * STAGE_ASPECT;
  const width = Math.max(
    STAGE_MIN_WIDTH_PX,
    Math.min(byViewport, STAGE_MAX_WIDTH_PX, byHeight)
  );
  const height = width / STAGE_ASPECT;
  return {
    width: Math.round(width),
    height: Math.round(height),
    mobile,
  };
}

type ForkliftLockPrototypeProps = {
  /** 画像配信ベースURL（登録済み端末用） */
  assetBase?: string;
  /** 判定API（本番は /api/auth/device/unlock） */
  unlockUrl?: string;
  /** 5回不正解後など、ID・パスワード解除へ切り替えるとき */
  onRequiresPassword?: () => void;
  /** 解除成功時（unlockToken を渡す） */
  onUnlocked?: (unlockToken: string) => void;
  /** フッターの試作品表記を隠す */
  productionMode?: boolean;
};

type DragState = {
  vehicleId: VehicleId;
  pointerId: number | null;
  pointerType: string;
  startClientX: number;
  startClientY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  moved: boolean;
  /** finish 再入・二重 verify 防止 */
  finishing: boolean;
  /** setPointerCapture 成功時は true（window フォールバック不要） */
  captureActive: boolean;
};

type LockDebugSnapshot = {
  pointerType: string;
  grabOffsetX: number;
  grabOffsetY: number;
  endX: number;
  endY: number;
  sentX: number;
  sentY: number;
  endSentMatch: boolean;
  stage: { left: number; top: number; width: number; height: number } | null;
  apiMatched: boolean | null;
  apiStatus: string;
  note: string;
};

/**
 * ロック画面（フェーズ2デザインを維持）
 * - 3台とも同じ操作で移動できるが、正解はサーバー側で車両＋座標を判定
 * - 古い Edge 向けにステージ寸法と入力イベントをフォールバック
 */
export function ForkliftLockPrototype({
  assetBase = "/api/proto-lock/asset",
  unlockUrl = "/api/proto-lock/check",
  onRequiresPassword,
  onUnlocked,
  productionMode = false,
}: ForkliftLockPrototypeProps = {}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const animFrameRef = useRef<number | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const usePointerRef = useRef(true);
  const verifyInFlightRef = useRef(false);
  const endDragListenersRef = useRef<(() => void) | null>(null);
  /** ピンチ（2本指）とドラッグの干渉防止 */
  const activePointersRef = useRef(new Set<number>());

  const [stageSize, setStageSize] = useState({ width: 640, height: 320, mobile: false });
  const [viewportMinHeight, setViewportMinHeight] = useState("100vh");
  const [positions, setPositions] = useState<Record<VehicleId, Point>>(initialPositions);
  const positionsRef = useRef(positions);
  const [facingRight, setFacingRight] = useState<Record<VehicleId, boolean>>(initialFacing);
  const [phase, setPhase] = useState<LockPhase>("idle");
  const phaseRef = useRef(phase);
  const [activeId, setActiveId] = useState<VehicleId | null>(null);
  const activeIdRef = useRef<VehicleId | null>(null);
  const [bobOffsetPx, setBobOffsetPx] = useState(0);
  const [feedback, setFeedback] = useState<{
    kind: "hint" | "wrong" | "error";
    text: string;
  } | null>(null);
  /** 開発環境かつ ?lockDebug=1 のときだけ有効（本番バンドルでは常に false） */
  const [lockDebugEnabled, setLockDebugEnabled] = useState(false);
  const [lockDebug, setLockDebug] = useState<LockDebugSnapshot | null>(null);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    if (process.env.NODE_ENV !== "development") {
      setLockDebugEnabled(false);
      return;
    }
    try {
      const params = new URLSearchParams(window.location.search);
      setLockDebugEnabled(params.has("lockDebug"));
    } catch {
      setLockDebugEnabled(false);
    }
  }, []);

  const readStageRect = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      left: Math.round(rect.left * 100) / 100,
      top: Math.round(rect.top * 100) / 100,
      width: Math.round(rect.width * 100) / 100,
      height: Math.round(rect.height * 100) / 100,
    };
  }, []);

  const updateVehiclePos = useCallback((id: VehicleId, next: Point) => {
    positionsRef.current = { ...positionsRef.current, [id]: next };
    setPositions(positionsRef.current);
  }, []);

  const stopAnimation = useCallback(() => {
    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    setBobOffsetPx(0);
  }, []);

  useEffect(() => stopAnimation, [stopAnimation]);

  const refreshStageSize = useCallback(() => {
    setStageSize(computeStageSize());
  }, []);

  useEffect(() => {
    usePointerRef.current = supportsPointerEvents();
    setViewportMinHeight(supportsDvh() ? "100dvh" : "100vh");
    refreshStageSize();

    const onResize = () => refreshStageSize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    // ピンチズーム後もステージ寸法・正規化座標を合わせる
    const vv = window.visualViewport;
    vv?.addEventListener("resize", onResize);
    vv?.addEventListener("scroll", onResize);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => refreshStageSize());
      ro.observe(document.documentElement);
    }

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      vv?.removeEventListener("resize", onResize);
      vv?.removeEventListener("scroll", onResize);
      ro?.disconnect();
    };
  }, [refreshStageSize]);

  const clientToNormalized = useCallback((clientX: number, clientY: number): Point | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp((clientX - rect.left) / rect.width, BOUNDS.minX, BOUNDS.maxX),
      y: clamp((clientY - rect.top) / rect.height, BOUNDS.minY, BOUNDS.maxY),
    };
  }, []);

  const animateVehicleTo = useCallback(
    (
      id: VehicleId,
      target: Point,
      durationMs: number,
      withEngineBob: boolean,
      onArrive: () => void
    ) => {
      stopAnimation();
      const from = positionsRef.current[id];
      const dx = target.x - from.x;
      if (Math.abs(dx) > 0.015) {
        setFacingRight((prev) => ({ ...prev, [id]: dx > 0 }));
      }

      const start = performance.now();
      const tick = (now: number) => {
        const rawT = clamp((now - start) / durationMs, 0, 1);
        const eased = easeOutCubic(rawT);
        updateVehiclePos(id, {
          x: from.x + (target.x - from.x) * eased,
          y: from.y + (target.y - from.y) * eased,
        });
        if (withEngineBob && rawT < 1) {
          setBobOffsetPx(-Math.abs(Math.sin(rawT * Math.PI * 5)) * 2.5);
        } else {
          setBobOffsetPx(0);
        }

        if (rawT < 1) {
          animFrameRef.current = requestAnimationFrame(tick);
        } else {
          animFrameRef.current = null;
          setBobOffsetPx(0);
          onArrive();
        }
      };

      animFrameRef.current = requestAnimationFrame(tick);
    },
    [stopAnimation, updateVehiclePos]
  );

  /** サーバー側で車両種別＋座標を判定（理由は返さない） */
  const verifyMove = useCallback(
    async (id: VehicleId, target: Point, debugMeta?: Partial<LockDebugSnapshot>) => {
      if (verifyInFlightRef.current) return;
      verifyInFlightRef.current = true;
      setPhase("checking");
      setFeedback(null);

      const sent = {
        x: Math.round(target.x * 100000) / 100000,
        y: Math.round(target.y * 100000) / 100000,
      };

      if (process.env.NODE_ENV === "development" && lockDebugEnabled) {
        setLockDebug((prev) => ({
          pointerType: debugMeta?.pointerType ?? prev?.pointerType ?? "",
          grabOffsetX: debugMeta?.grabOffsetX ?? prev?.grabOffsetX ?? 0,
          grabOffsetY: debugMeta?.grabOffsetY ?? prev?.grabOffsetY ?? 0,
          endX: debugMeta?.endX ?? sent.x,
          endY: debugMeta?.endY ?? sent.y,
          sentX: sent.x,
          sentY: sent.y,
          endSentMatch:
            debugMeta?.endSentMatch ??
            (Math.abs((debugMeta?.endX ?? sent.x) - sent.x) < 1e-9 &&
              Math.abs((debugMeta?.endY ?? sent.y) - sent.y) < 1e-9),
          stage: debugMeta?.stage ?? readStageRect(),
          apiMatched: null,
          apiStatus: "pending",
          note: debugMeta?.note ?? "verify",
        }));
      }

      try {
        const res = await fetch(unlockUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          cache: "no-store",
          body: JSON.stringify({ vehicle: id, x: target.x, y: target.y }),
        });

        if (!res.ok && res.status !== 200) {
          throw new Error(`HTTP ${res.status}`);
        }

        const data = (await res.json()) as {
          matched?: boolean;
          unlockToken?: string;
          message?: string;
          error?: string;
          requiresPassword?: boolean;
        };

        if (process.env.NODE_ENV === "development" && lockDebugEnabled) {
          setLockDebug((prev) =>
            prev
              ? {
                  ...prev,
                  sentX: sent.x,
                  sentY: sent.y,
                  apiMatched: data.matched === true,
                  apiStatus: data.requiresPassword
                    ? "requiresPassword"
                    : data.matched === true
                      ? "matched"
                      : "unmatched",
                }
              : prev
          );
        }

        if (data.matched === true) {
          if (!data.unlockToken) {
            setPhase("idle");
            setActiveId(null);
            setFeedback({
              kind: "error",
              text: "解除には成功しましたが、続行に必要な情報を受け取れませんでした。再読み込みしてもう一度お試しください。",
            });
            return;
          }
          setPhase("unlocked");
          setActiveId(null);
          setFeedback(null);
          // 遅延せずトークンを親へ渡す（業務 API 公開は acceptUnlockToken / UnlockTokenBridge 側）
          if (onUnlocked) {
            onUnlocked(data.unlockToken);
          }
          return;
        }

        if (data.requiresPassword) {
          setActiveId(null);
          setPhase("idle");
          onRequiresPassword?.();
          return;
        }

        setFeedback({
          kind: "wrong",
          text: data.message ?? data.error ?? WRONG_MESSAGE,
        });
        setPhase("returning");
        const home = VEHICLE_LAYOUT.find((v) => v.id === id)!.initial;
        animateVehicleTo(id, home, RETURN_DURATION_MS, false, () => {
          setFacingRight((prev) => ({
            ...prev,
            [id]: VEHICLE_LAYOUT.find((v) => v.id === id)!.initialFacingRight,
          }));
          setActiveId(null);
          setPhase("idle");
        });
      } catch {
        if (process.env.NODE_ENV === "development" && lockDebugEnabled) {
          setLockDebug((prev) =>
            prev ? { ...prev, apiMatched: false, apiStatus: "error" } : prev
          );
        }
        setFeedback({
          kind: "error",
          text: "通信エラーが発生しました。時間をおいてもう一度お試しください。",
        });
        setActiveId(null);
        setPhase("idle");
      } finally {
        verifyInFlightRef.current = false;
      }
    },
    [
      animateVehicleTo,
      lockDebugEnabled,
      onRequiresPassword,
      onUnlocked,
      readStageRect,
      unlockUrl,
    ]
  );

  const detachWindowDragListeners = useCallback(() => {
    endDragListenersRef.current?.();
    endDragListenersRef.current = null;
  }, []);

  const applyDragMove = useCallback(
    (clientX: number, clientY: number) => {
      const drag = dragStateRef.current;
      if (!drag || drag.finishing) return;

      const dist = Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY);
      if (!drag.moved && dist > TAP_MOVE_THRESHOLD_PX) {
        drag.moved = true;
        setPhase("dragging");
        setFeedback(null);
      }
      if (!drag.moved) return;

      const pointerNorm = clientToNormalized(clientX, clientY);
      if (!pointerNorm) return;

      const next: Point = {
        x: clamp(pointerNorm.x + drag.grabOffsetX, BOUNDS.minX, BOUNDS.maxX),
        y: clamp(pointerNorm.y + drag.grabOffsetY, BOUNDS.minY, BOUNDS.maxY),
      };

      const dx = next.x - positionsRef.current[drag.vehicleId].x;
      if (Math.abs(dx) > 0.002) {
        setFacingRight((prev) => ({ ...prev, [drag.vehicleId]: dx > 0 }));
      }
      updateVehiclePos(drag.vehicleId, next);
    },
    [clientToNormalized, updateVehiclePos]
  );

  const finishDrag = useCallback(
    (cancelled: boolean, clientX?: number, clientY?: number) => {
      const drag = dragStateRef.current;
      if (!drag || drag.finishing) return;
      drag.finishing = true;

      // pointerup / mouseup の最終座標を必ず反映してから判定する
      if (!cancelled && clientX !== undefined && clientY !== undefined) {
        applyDragMove(clientX, clientY);
      }

      const endPos = { ...positionsRef.current[drag.vehicleId] };
      const endX = Math.round(endPos.x * 100000) / 100000;
      const endY = Math.round(endPos.y * 100000) / 100000;

      dragStateRef.current = null;
      detachWindowDragListeners();

      if (cancelled) {
        setActiveId(null);
        setPhase("idle");
        return;
      }

      if (drag.moved) {
        void verifyMove(drag.vehicleId, endPos, {
          pointerType: drag.pointerType,
          grabOffsetX: Math.round(drag.grabOffsetX * 100000) / 100000,
          grabOffsetY: Math.round(drag.grabOffsetY * 100000) / 100000,
          endX,
          endY,
          sentX: endX,
          sentY: endY,
          endSentMatch: true,
          stage: readStageRect(),
          note: "drag-end",
        });
        return;
      }

      if (phaseRef.current === "selected" && activeIdRef.current === drag.vehicleId) {
        setActiveId(null);
        setPhase("idle");
        setFeedback(null);
      } else {
        setActiveId(drag.vehicleId);
        setPhase("selected");
        setFeedback({
          kind: "hint",
          text: "移動する場所をタップしてください。",
        });
      }
    },
    [applyDragMove, detachWindowDragListeners, readStageRect, verifyMove]
  );

  /** capture 失敗時のみ window にフォールバック（二重購読しない） */
  const attachWindowFallbackListeners = useCallback(
    (mode: "pointer" | "mouse", pointerId: number | null) => {
      detachWindowDragListeners();

      if (mode === "pointer") {
        const onMove = (event: PointerEvent) => {
          const drag = dragStateRef.current;
          if (!drag || drag.captureActive || drag.finishing) return;
          if (drag.pointerId !== event.pointerId) return;
          event.preventDefault();
          applyDragMove(event.clientX, event.clientY);
        };
        const onUp = (event: PointerEvent) => {
          const drag = dragStateRef.current;
          if (!drag || drag.captureActive || drag.finishing) return;
          if (drag.pointerId !== event.pointerId) return;
          finishDrag(false, event.clientX, event.clientY);
        };
        const onCancel = (event: PointerEvent) => {
          const drag = dragStateRef.current;
          if (!drag || drag.captureActive || drag.finishing) return;
          if (drag.pointerId !== event.pointerId) return;
          finishDrag(true);
        };
        window.addEventListener("pointermove", onMove, { passive: false });
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onCancel);
        endDragListenersRef.current = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
        };
        void pointerId;
        return;
      }

      const onMove = (event: MouseEvent) => {
        const drag = dragStateRef.current;
        if (!drag || drag.finishing) return;
        event.preventDefault();
        applyDragMove(event.clientX, event.clientY);
      };
      const onUp = (event: MouseEvent) => {
        const drag = dragStateRef.current;
        if (!drag || drag.finishing) return;
        finishDrag(false, event.clientX, event.clientY);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      endDragListenersRef.current = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
    },
    [applyDragMove, detachWindowDragListeners, finishDrag]
  );

  useEffect(() => () => detachWindowDragListeners(), [detachWindowDragListeners]);

  const beginDragOnVehicle = useCallback(
    (
      id: VehicleId,
      clientX: number,
      clientY: number,
      pointerId: number | null,
      pointerType: string,
      target?: HTMLElement | null
    ) => {
      const currentPhase = phaseRef.current;
      if (
        currentPhase === "driving" ||
        currentPhase === "checking" ||
        currentPhase === "returning" ||
        currentPhase === "unlocked"
      ) {
        return;
      }
      // 既存ドラッグ中の再開始を拒否（二重開始防止）
      if (dragStateRef.current && !dragStateRef.current.finishing) return;

      const pointerNorm = clientToNormalized(clientX, clientY);
      const current = positionsRef.current[id];

      let captureActive = false;
      if (
        pointerId !== null &&
        target &&
        typeof target.setPointerCapture === "function"
      ) {
        try {
          target.setPointerCapture(pointerId);
          captureActive =
            typeof target.hasPointerCapture === "function"
              ? target.hasPointerCapture(pointerId)
              : true;
        } catch {
          captureActive = false;
        }
      }

      dragStateRef.current = {
        vehicleId: id,
        pointerId,
        pointerType,
        startClientX: clientX,
        startClientY: clientY,
        grabOffsetX: pointerNorm ? current.x - pointerNorm.x : 0,
        grabOffsetY: pointerNorm ? current.y - pointerNorm.y : 0,
        moved: false,
        finishing: false,
        captureActive,
      };
      setActiveId(id);

      // Pointer capture 成功時はボタン上の React ハンドラが主経路。
      // 失敗時／Mouse のみ環境は window フォールバック。
      if (!captureActive) {
        attachWindowFallbackListeners(
          pointerId !== null ? "pointer" : "mouse",
          pointerId
        );
      } else {
        detachWindowDragListeners();
      }
    },
    [attachWindowFallbackListeners, clientToNormalized, detachWindowDragListeners]
  );

  const handleVehiclePointerDown = (
    id: VehicleId,
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (!usePointerRef.current) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    activePointersRef.current.add(event.pointerId);
    // 2本指以上はピンチズーム優先（ドラッグ開始しない／既存ドラッグは取消）
    if (activePointersRef.current.size > 1) {
      if (dragStateRef.current && !dragStateRef.current.finishing) {
        finishDrag(true);
      }
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    beginDragOnVehicle(
      id,
      event.clientX,
      event.clientY,
      event.pointerId,
      event.pointerType || "pointer",
      event.currentTarget
    );
  };

  const handleVehiclePointerMove = (
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (!usePointerRef.current) return;
    if (activePointersRef.current.size > 1) {
      if (dragStateRef.current && !dragStateRef.current.finishing) {
        finishDrag(true);
      }
      return;
    }
    const drag = dragStateRef.current;
    if (!drag || drag.finishing) return;
    if (drag.pointerId !== event.pointerId) return;
    // capture 成功時のみボタン経路を使う（失敗時は window 側）
    if (!drag.captureActive) return;
    event.preventDefault();
    applyDragMove(event.clientX, event.clientY);
  };

  const handleVehiclePointerUp = (
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (!usePointerRef.current) return;
    activePointersRef.current.delete(event.pointerId);
    const drag = dragStateRef.current;
    if (!drag || drag.finishing) return;
    if (drag.pointerId !== event.pointerId) return;
    if (!drag.captureActive) return;
    if (
      typeof event.currentTarget.releasePointerCapture === "function" &&
      typeof event.currentTarget.hasPointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // ignore
      }
    }
    finishDrag(false, event.clientX, event.clientY);
  };

  const handleVehiclePointerCancel = (
    event: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (!usePointerRef.current) return;
    activePointersRef.current.delete(event.pointerId);
    const drag = dragStateRef.current;
    if (!drag || drag.finishing) return;
    if (drag.pointerId !== event.pointerId) return;
    finishDrag(true);
  };

  const handleVehicleMouseDown = (
    id: VehicleId,
    event: React.MouseEvent<HTMLButtonElement>
  ) => {
    // Pointer Events 対応環境では mouse 互換イベントを無視（二重開始防止）
    if (usePointerRef.current) return;
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    beginDragOnVehicle(
      id,
      event.clientX,
      event.clientY,
      null,
      "mouse",
      event.currentTarget
    );
  };

  /** 選択中に建物上をタップ → 短い走行アニメのあと判定 */
  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!usePointerRef.current) return;
    if (phaseRef.current !== "selected" || !activeIdRef.current) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if ((event.target as HTMLElement | null)?.closest?.("button")) return;

    const dest = clientToNormalized(event.clientX, event.clientY);
    if (!dest) return;

    const movingId = activeIdRef.current;
    const pointerType = event.pointerType || "pointer";
    setPhase("driving");
    setFeedback(null);
    animateVehicleTo(movingId, dest, DRIVE_DURATION_MS, true, () => {
      const end = { ...dest };
      void verifyMove(movingId, end, {
        pointerType,
        grabOffsetX: 0,
        grabOffsetY: 0,
        endX: Math.round(end.x * 100000) / 100000,
        endY: Math.round(end.y * 100000) / 100000,
        sentX: Math.round(end.x * 100000) / 100000,
        sentY: Math.round(end.y * 100000) / 100000,
        endSentMatch: true,
        stage: readStageRect(),
        note: "stage-tap",
      });
    });
  };

  const handleStageMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (usePointerRef.current) return;
    if (phaseRef.current !== "selected" || !activeIdRef.current) return;
    if (event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest?.("button")) return;

    const dest = clientToNormalized(event.clientX, event.clientY);
    if (!dest) return;

    const movingId = activeIdRef.current;
    setPhase("driving");
    setFeedback(null);
    animateVehicleTo(movingId, dest, DRIVE_DURATION_MS, true, () => {
      const end = { ...dest };
      void verifyMove(movingId, end, {
        pointerType: "mouse",
        grabOffsetX: 0,
        grabOffsetY: 0,
        endX: Math.round(end.x * 100000) / 100000,
        endY: Math.round(end.y * 100000) / 100000,
        sentX: Math.round(end.x * 100000) / 100000,
        sentY: Math.round(end.y * 100000) / 100000,
        endSentMatch: true,
        stage: readStageRect(),
        note: "stage-tap-mouse",
      });
    });
  };

  const handleReset = () => {
    stopAnimation();
    dragStateRef.current = null;
    verifyInFlightRef.current = false;
    detachWindowDragListeners();
    const next = initialPositions();
    positionsRef.current = next;
    setPositions(next);
    setFacingRight(initialFacing());
    setActiveId(null);
    setPhase("idle");
    setFeedback(null);
  };

  const isBusy = phase === "driving" || phase === "checking" || phase === "returning";

  return (
    <main
      className="relative flex w-full flex-col items-center justify-between overflow-x-hidden select-none"
      style={{
        fontFamily: LOCK_FONT,
        overscrollBehavior: "contain",
        minHeight: viewportMinHeight,
        background:
          "radial-gradient(ellipse at 50% 42%, #fffefa 0%, #fcf9f2 55%, #f5efe1 100%)",
        color: "#3f382f",
      }}
    >
      {productionMode && (
        <div className="absolute right-3 top-3 z-20 opacity-80">
          <AdminLogoTap>
            <CompanyLogoMark compact />
          </AdminLogoTap>
        </div>
      )}
      <header
        className={`z-10 flex w-full max-w-4xl flex-col items-center text-center ${
          stageSize.mobile
            ? "px-2 pt-2 pb-1"
            : "px-4 pt-5 pb-2 [@media(max-height:500px)]:pt-2 [@media(max-height:500px)]:pb-1"
        }`}
      >
        <p
          className={`font-bold tracking-wide text-[#5a4e3f] ${
            stageSize.mobile
              ? "text-base"
              : "text-xl sm:text-2xl [@media(max-height:500px)]:text-base"
          }`}
        >
          お疲れ様です！
        </p>
        <h1
          className={`mt-1 font-bold leading-snug text-[#3a3127] ${
            stageSize.mobile
              ? "text-sm"
              : "text-lg sm:text-2xl md:text-[26px] [@media(max-height:500px)]:mt-0.5 [@media(max-height:500px)]:text-base"
          }`}
        >
          いつもの位置に戻してください。
        </h1>
      </header>

      <section
        aria-label="会社の建物"
        className={`flex w-full flex-1 flex-col items-center justify-center py-1 ${
          stageSize.mobile ? "px-1" : "px-2 sm:px-5"
        }`}
      >
        <div
          ref={stageRef}
          onPointerDown={handleStagePointerDown}
          onMouseDown={handleStageMouseDown}
          className="relative"
          style={{
            width: stageSize.width,
            height: stageSize.height,
            touchAction: "none",
            cursor: phase === "selected" ? "pointer" : "default",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`${assetBase}/building.png`}
            alt="会社の建物"
            draggable={false}
            onLoad={refreshStageSize}
            className="pointer-events-none absolute inset-0 select-none"
            style={{
              width: "100%",
              height: "100%",
              objectFit: "fill",
              mixBlendMode: "multiply",
            }}
          />

          {/* パレット（装飾のみ・操作不可） */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`${assetBase}/pallets.svg`}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="pointer-events-none absolute select-none"
            style={{
              left: "61.5%",
              top: "60.8%",
              width: "3.6%",
              transform: "translate(-50%, -50%)",
              opacity: 0.9,
            }}
          />

          {VEHICLE_LAYOUT.map((vehicle) => {
            const pos = positions[vehicle.id];
            const selected = phase === "selected" && activeId === vehicle.id;
            const dragging = phase === "dragging" && activeId === vehicle.id;
            const driving =
              (phase === "driving" || phase === "returning" || phase === "checking") &&
              activeId === vehicle.id;
            const bob = driving || dragging ? bobOffsetPx : 0;
            const zIndex = activeId === vehicle.id ? 24 : 20;
            const src = `${assetBase}/${VEHICLE_FILES[vehicle.id]}`;
            // スマホは見た目・タッチ判定を拡大（正規化座標・判定ロジックは変更しない）
            const sizeBoost = stageSize.mobile ? 1.55 : 1;
            const hitBoost = stageSize.mobile ? 1.75 : 1;
            const hitW = Math.max(
              vehicle.hitMinPx * hitBoost,
              (vehicle.hitWidthPct / 100) * stageSize.width * hitBoost
            );
            const hitH = Math.max(
              vehicle.hitMinPx * hitBoost,
              (vehicle.hitHeightPct / 100) * stageSize.height * hitBoost
            );
            const visualW = Math.max(
              vehicle.visualMinPx * sizeBoost,
              (vehicle.visualWidthPct / 100) * hitW * (stageSize.mobile ? 1.15 : 1)
            );

            return (
              <button
                key={vehicle.id}
                type="button"
                aria-label="車両"
                aria-pressed={selected}
                disabled={phase === "unlocked"}
                onPointerDown={(e) => handleVehiclePointerDown(vehicle.id, e)}
                onPointerMove={handleVehiclePointerMove}
                onPointerUp={handleVehiclePointerUp}
                onPointerCancel={handleVehiclePointerCancel}
                onMouseDown={(e) => handleVehicleMouseDown(vehicle.id, e)}
                className="absolute flex items-center justify-center rounded-full bg-transparent p-0 focus:outline-none focus-visible:ring-4 focus-visible:ring-amber-400/70"
                style={{
                  left: `${pos.x * 100}%`,
                  top: `${pos.y * 100}%`,
                  width: hitW,
                  height: hitH,
                  transform: `translate(-50%, -50%) translateY(${bob}px)`,
                  touchAction: "none",
                  cursor: dragging ? "grabbing" : isBusy ? "wait" : "grab",
                  zIndex,
                }}
              >
                {(selected || dragging) && (
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute inset-[10%] rounded-full ${
                      selected ? "animate-pulse" : ""
                    }`}
                    style={{
                      background:
                        "radial-gradient(circle, rgba(245, 194, 66, 0.36) 0%, rgba(245, 194, 66, 0.12) 60%, rgba(245, 194, 66, 0) 78%)",
                      boxShadow: selected
                        ? "0 0 0 2.5px rgba(217, 155, 38, 0.55)"
                        : "none",
                    }}
                  />
                )}

                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="pointer-events-none relative select-none"
                  style={{
                    width: visualW,
                    height: "auto",
                    opacity: 0.96,
                    transform: `${facingRight[vehicle.id] ? "scaleX(-1)" : "scaleX(1)"} ${
                      dragging ? "scale(1.08)" : selected ? "scale(1.05)" : "scale(1)"
                    }`,
                    transition: dragging ? "none" : "transform 160ms ease-out",
                    filter: dragging
                      ? "drop-shadow(0 10px 10px rgba(68, 52, 28, 0.34))"
                      : "drop-shadow(0 4px 5px rgba(68, 52, 28, 0.28))",
                  }}
                />
              </button>
            );
          })}

          {phase === "unlocked" && (
            <div
              role="status"
              aria-live="polite"
              className="absolute inset-0 z-30 flex flex-col items-center justify-center px-4 text-center"
              style={{ background: "rgba(253, 250, 243, 0.9)" }}
            >
              <p className="text-xl font-bold leading-relaxed text-[#3a4a35] sm:text-3xl">
                今日も一日よろしくお願いします。
              </p>
              {!productionMode && (
                <>
                  <p className="mt-2 text-sm text-[#6b6256] sm:text-base">
                    （試作品のため業務画面へは移動しません）
                  </p>
                  <button
                    type="button"
                    onClick={handleReset}
                    className="mt-4 rounded-full bg-[#6d8764] px-6 py-2.5 text-base font-bold text-white shadow-sm transition hover:bg-[#5c7454] active:scale-95"
                  >
                    もう一度試す
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div
          role="status"
          aria-live="polite"
          className="mt-2 flex min-h-10 items-center justify-center px-4 text-center [@media(max-height:500px)]:mt-1 [@media(max-height:500px)]:min-h-7"
        >
          {feedback ? (
            <p
              className={`text-base font-bold sm:text-lg [@media(max-height:500px)]:text-sm ${
                feedback.kind === "error"
                  ? "text-[#9f3a38]"
                  : feedback.kind === "wrong"
                    ? "text-[#8c5a2b]"
                    : "text-[#5f5443]"
              }`}
            >
              {feedback.text}
            </p>
          ) : phase === "checking" ? (
            <p className="text-base text-[#7a6f5f] [@media(max-height:500px)]:text-sm">
              確認しています…
            </p>
          ) : (
            <p className="text-sm text-[#7e7262] sm:text-base [@media(max-height:500px)]:text-xs">
              ドラッグ、またはタップして移動先を選んでください
            </p>
          )}
        </div>
      </section>

      <footer className="flex w-full items-center justify-center gap-4 px-4 pb-3 pt-1 text-xs text-[#918470] [@media(max-height:500px)]:pb-1">
        {!productionMode && (
          <span>フェーズ2 ローカル試作品（仮判定・業務データ未接続）</span>
        )}
        <button
          type="button"
          onClick={handleReset}
          className="underline decoration-[#b9ad9c] underline-offset-2 hover:text-[#5a4e3f]"
        >
          位置を戻す
        </button>
      </footer>

      {process.env.NODE_ENV === "development" && lockDebugEnabled && lockDebug && (
        <aside
          aria-label="lock debug"
          className="pointer-events-none fixed bottom-2 left-2 z-50 max-w-[min(100vw-16px,360px)] rounded border border-[#c4b8a4] bg-[#fffdf8]/95 p-2 font-mono text-[10px] leading-relaxed text-[#3f382f] shadow"
        >
          <div>pointerType: {lockDebug.pointerType}</div>
          <div>
            grabOffset: {lockDebug.grabOffsetX}, {lockDebug.grabOffsetY}
          </div>
          <div>
            end: {lockDebug.endX}, {lockDebug.endY}
          </div>
          <div>
            sent: {lockDebug.sentX}, {lockDebug.sentY}
          </div>
          <div>end==sent: {String(lockDebug.endSentMatch)}</div>
          <div>
            stage:{" "}
            {lockDebug.stage
              ? `${lockDebug.stage.width}x${lockDebug.stage.height}@${lockDebug.stage.left},${lockDebug.stage.top}`
              : "null"}
          </div>
          <div>
            api: {lockDebug.apiStatus}
            {lockDebug.apiMatched === null ? "" : ` matched=${String(lockDebug.apiMatched)}`}
          </div>
          <div>note: {lockDebug.note}</div>
        </aside>
      )}
    </main>
  );
}
