"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AccessButton } from "@/components/ui/AccessButton";
import { AccessInput } from "@/components/ui/AccessInput";
import { playScanSuccessFeedback } from "@/lib/barcode/scan-feedback";
import type { LiveScanControls } from "@/lib/barcode/scan-client";
import { fetchProducts } from "@/lib/supabase/client";
import type { Product } from "@/lib/types/product";
import type {
  KeyenceImportRow,
  KeyenceMovementType,
} from "@/lib/types/keyence-import";
import { computeProjectedQuantity } from "@/lib/utils/keyence-projected-qty";
import { canUseBarcodeCamera } from "@/lib/barcode/scan-client";

export type CameraScanAddPayload = {
  part_number: string;
  product_name: string;
  shelf_code: string;
  movement_type: KeyenceMovementType;
  quantity: number;
  memo: string;
  staff_code: string;
};

/** 担当者番号は文字列のまま保持し、先頭ゼロを消さない */
function normalizeStaffCode(raw: string): string {
  return raw.trim();
}

type KeyenceCameraScanDialogProps = {
  existingRows: KeyenceImportRow[];
  onAdd: (row: CameraScanAddPayload) => void;
  onClose: () => void;
  onRequestManual: () => void;
};

type DraftState = {
  part_number: string;
  product: Product | null;
  unregistered: boolean;
  movement_type: KeyenceMovementType;
  quantity: number;
};

/** 同一コードの意図しない連続読取を抑える時間 */
const SAME_CODE_COOLDOWN_MS = 1800;

export function KeyenceCameraScanDialog({
  existingRows,
  onAdd,
  onClose,
  onRequestManual,
}: KeyenceCameraScanDialogProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<LiveScanControls | null>(null);
  const productsRef = useRef<Map<string, Product>>(new Map());
  const productsReadyRef = useRef<Promise<void>>(Promise.resolve());
  const acceptingRef = useRef(true);
  const lastScanRef = useRef<{ code: string; at: number } | null>(null);
  const movementTypeRef = useRef<KeyenceMovementType>("in");
  const closedRef = useRef(false);
  const startGenRef = useRef(0);

  const cameraAvailable = canUseBarcodeCamera();
  const [cameraOk] = useState(cameraAvailable);
  const [cameraChecked] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [staffCode, setStaffCode] = useState("");
  const [staffInput, setStaffInput] = useState("");
  const [staffReady, setStaffReady] = useState(false);
  const [staffEditing, setStaffEditing] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);
  const staffCodeRef = useRef("");
  staffCodeRef.current = staffCode;
  const [starting, setStarting] = useState(false);
  const [status, setStatus] = useState("担当者番号を入力してください");
  const [movementType, setMovementType] = useState<KeyenceMovementType>("in");
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const torchOnRef = useRef(false);
  torchOnRef.current = torchOn;
  movementTypeRef.current = movementType;

  const stopCamera = useCallback(() => {
    startGenRef.current += 1;
    controlsRef.current?.stop();
    controlsRef.current = null;
    const video = videoRef.current;
    const stream = video?.srcObject;
    if (stream instanceof MediaStream) {
      stream.getTracks().forEach((track) => track.stop());
    }
    if (video) video.srcObject = null;
    setTorchOn(false);
    setTorchSupported(false);
    setStarting(false);
  }, []);

  useEffect(() => {
    if (!staffReady) return;
    closedRef.current = false;
    let cancelled = false;
    productsReadyRef.current = (async () => {
      try {
        const products = await fetchProducts();
        if (cancelled || closedRef.current) return;
        productsRef.current = new Map(products.map((p) => [p.part_number, p]));
      } catch {
        if (!cancelled && !closedRef.current) {
          setCameraError("商品マスタの準備に失敗しました。");
        }
      }
    })();

    if (!cameraAvailable) {
      setStarting(false);
      setStatus("バーコードを枠内にかざしてください");
      return () => {
        cancelled = true;
      };
    }

    const gen = ++startGenRef.current;
    setStarting(true);
    setStatus("カメラ起動中…");

    (async () => {
      try {
        const scanApi = await import("@/lib/barcode/scan-client");
        if (cancelled || closedRef.current || gen !== startGenRef.current) return;
        const video = videoRef.current;
        if (!video) return;
        const controls = await scanApi.startLiveBarcodeScan(
          video,
          (result) => {
            void handleDecoded(result.text);
          },
          (message) => {
            if (!cancelled && !closedRef.current) setCameraError(message);
          }
        );
        if (
          cancelled ||
          closedRef.current ||
          gen !== startGenRef.current
        ) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
        setStarting(false);
        setStatus("バーコードを枠内にかざしてください");
        const detectTorch = () => {
          if (
            cancelled ||
            closedRef.current ||
            controlsRef.current !== controls
          ) {
            return;
          }
          const supported = controls.isTorchSupported();
          setTorchSupported(supported);
          if (supported && torchOnRef.current) {
            void controls.setTorch(true);
          }
        };
        detectTorch();
        window.setTimeout(detectTorch, 400);
      } catch (err) {
        if (cancelled || closedRef.current || gen !== startGenRef.current) {
          return;
        }
        setStarting(false);
        const raw = err instanceof Error ? err.message : "";
        const denied =
          /NotAllowed|Permission|denied/i.test(raw) ||
          (err instanceof DOMException && err.name === "NotAllowedError");
        const missing =
          /NotFound|Requested device not found|Overconstrained/i.test(raw) ||
          (err instanceof DOMException &&
            (err.name === "NotFoundError" || err.name === "OverconstrainedError"));
        setCameraError(
          denied
            ? "カメラの使用が許可されていません。ブラウザの設定を確認するか、手動入力をご利用ください。"
            : missing
              ? "カメラを起動できませんでした。手動入力をご利用ください。"
              : "カメラを起動できませんでした。手動入力をご利用ください。"
        );
      }
    })();

    return () => {
      cancelled = true;
      closedRef.current = true;
      stopCamera();
    };
    // 担当者番号の確定後に起動する。連続読取はストリームを再利用する。
  }, [cameraAvailable, staffReady, stopCamera]);

  const confirmStaffStart = () => {
    const next = normalizeStaffCode(staffInput);
    if (!next) {
      setStaffError("担当者番号を入力してください。");
      return;
    }
    setStaffError(null);
    setStaffCode(next);
    staffCodeRef.current = next;
    setStaffReady(true);
    setStaffEditing(false);
  };

  const startStaffChange = () => {
    setStaffInput(staffCode);
    setStaffError(null);
    setStaffEditing(true);
    acceptingRef.current = false;
    controlsRef.current?.pause();
  };

  const applyStaffChange = () => {
    const next = normalizeStaffCode(staffInput);
    if (!next) {
      setStaffError("担当者番号を入力してください。");
      return;
    }
    setStaffError(null);
    setStaffCode(next);
    staffCodeRef.current = next;
    setStaffEditing(false);
    if (!draft) {
      acceptingRef.current = true;
      controlsRef.current?.resume();
    }
  };

  const cancelStaffChange = () => {
    setStaffInput(staffCode);
    setStaffError(null);
    setStaffEditing(false);
    if (!draft) {
      acceptingRef.current = true;
      controlsRef.current?.resume();
    }
  };

  const handleDecoded = async (text: string) => {
    if (!acceptingRef.current || closedRef.current) return;
    if (!normalizeStaffCode(staffCodeRef.current)) return;
    const last = lastScanRef.current;
    if (
      last &&
      last.code === text &&
      Date.now() - last.at < SAME_CODE_COOLDOWN_MS
    ) {
      return;
    }
    acceptingRef.current = false;
    lastScanRef.current = { code: text, at: Date.now() };
    playScanSuccessFeedback();
    controlsRef.current?.pause();
    await productsReadyRef.current;
    if (closedRef.current) return;
    const product = productsRef.current.get(text) ?? null;
    setDraft({
      part_number: text,
      product,
      unregistered: !product,
      movement_type: movementTypeRef.current,
      quantity: 1,
    });
    setStatus("内容を確認して一覧に追加してください");
  };

  const resumeScanning = (message: string) => {
    acceptingRef.current = true;
    setDraft(null);
    setStatus(message);
    const controls = controlsRef.current;
    if (controls) {
      setStarting(false);
      controls.resume();
      return;
    }
    setStarting(true);
    setStatus("カメラ起動中…");
  };

  const handleAdd = () => {
    if (!draft) return;
    if (draft.quantity <= 0) {
      setStatus("数量は1以上で入力してください。");
      return;
    }
    const currentStaff = normalizeStaffCode(staffCodeRef.current);
    if (!currentStaff) {
      setStatus("担当者番号を入力してください。");
      return;
    }
    onAdd({
      part_number: draft.part_number,
      product_name: draft.product?.name ?? "",
      shelf_code: draft.product?.shelf_code ?? "",
      movement_type: draft.movement_type,
      quantity: draft.quantity,
      memo: "カメラ読取",
      staff_code: currentStaff,
    });
    setMovementType(draft.movement_type);
    lastScanRef.current = { code: draft.part_number, at: Date.now() };
    resumeScanning("追加しました。次のバーコードをかざしてください");
  };

  const handleSkip = () => {
    resumeScanning("バーコードを枠内にかざしてください");
  };

  const toggleTorch = async () => {
    const next = !torchOn;
    const ok = await controlsRef.current?.setTorch(next);
    if (ok) setTorchOn(next);
  };

  const closeDialog = () => {
    closedRef.current = true;
    stopCamera();
    onClose();
  };

  const currentQty = draft?.product?.quantity ?? 0;
  const projected =
    draft &&
    computeProjectedQuantity({
      partNumber: draft.part_number,
      currentQuantity: currentQty,
      rows: existingRows,
      draft: {
        movement_type: draft.movement_type,
        quantity: draft.quantity,
      },
    });

  const stockWarn =
    draft &&
    draft.product &&
    draft.movement_type === "out" &&
    projected != null &&
    projected < 0;

  const showManualFallback =
    cameraChecked && (!cameraOk || Boolean(cameraError));

  return (
    <div
      className="keyence-scanner-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="keyence-camera-title"
    >
      <div className="keyence-scanner-shell">
        <div className="keyence-scanner-top">
          <p className="keyence-scanner-status" id="keyence-camera-title">
            {!staffReady
              ? "担当者番号を入力してください"
              : starting && !draft
                ? "カメラ起動中…"
                : status}
          </p>
          <div className="keyence-scanner-top-actions">
            {staffReady && torchSupported && !draft && (
              <button
                type="button"
                className="keyence-scanner-chip"
                onClick={() => void toggleTorch()}
                aria-pressed={torchOn}
              >
                {torchOn ? "ライトOFF" : "ライトON"}
              </button>
            )}
            <button
              type="button"
              className="keyence-scanner-chip"
              onClick={closeDialog}
            >
              閉じる
            </button>
          </div>
        </div>

        {!staffReady && (
          <div className="keyence-scanner-staff">
            <label htmlFor="camera-staff-code">担当者番号</label>
            <input
              id="camera-staff-code"
              type="text"
              inputMode="text"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              value={staffInput}
              onChange={(e) => setStaffInput(e.target.value)}
              required
            />
            <p className="keyence-scanner-staff-help">
              入出庫の担当者番号です。端末登録の内線番号とは別です。
            </p>
            {staffError && (
              <p className="keyence-scanner-message keyence-scanner-message-error">
                {staffError}
              </p>
            )}
            <AccessButton variant="green" onClick={confirmStaffStart}>
              読取を開始
            </AccessButton>
          </div>
        )}

        {staffReady && (
          <div className="keyence-scanner-staff-bar">
            {staffEditing ? (
              <>
                <label htmlFor="camera-staff-code-edit">担当者番号</label>
                <input
                  id="camera-staff-code-edit"
                  type="text"
                  autoComplete="off"
                  value={staffInput}
                  onChange={(e) => setStaffInput(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="keyence-scanner-chip"
                  onClick={applyStaffChange}
                >
                  変更を保存
                </button>
                <button
                  type="button"
                  className="keyence-scanner-chip"
                  onClick={cancelStaffChange}
                >
                  取消
                </button>
              </>
            ) : (
              <>
                <span>担当者番号: {staffCode}</span>
                <button
                  type="button"
                  className="keyence-scanner-chip"
                  onClick={startStaffChange}
                >
                  担当者変更
                </button>
              </>
            )}
            {staffError && (
              <p className="keyence-scanner-message keyence-scanner-message-error">
                {staffError}
              </p>
            )}
          </div>
        )}

        {staffReady && cameraChecked && !cameraOk && (
          <div className="keyence-scanner-message">
            この端末ではカメラを使えません。手動入力をご利用ください。
          </div>
        )}

        {staffReady && cameraError && (
          <div className="keyence-scanner-message keyence-scanner-message-error">
            {cameraError}
          </div>
        )}

        {staffReady && cameraOk && (
          <div
            className={
              draft
                ? "keyence-scanner-stage keyence-scanner-stage-held"
                : "keyence-scanner-stage"
            }
          >
            <video
              ref={videoRef}
              className="keyence-scanner-video"
              muted
              playsInline
              autoPlay
            />
            {!draft && (
              <div className="keyence-scanner-guide" aria-hidden>
                <div className="keyence-scanner-frame">
                  <span className="keyence-scanner-line" />
                </div>
              </div>
            )}
            {starting && !draft && (
              <p className="keyence-scanner-starting">カメラ起動中…</p>
            )}
          </div>
        )}

        {draft && (
          <div className="keyence-scanner-result">
            <p className="keyence-scanner-result-label">担当者番号</p>
            <p className="keyence-scanner-result-meta">{staffCode}</p>
            <p className="keyence-scanner-result-label">品番</p>
            <p className="keyence-scanner-result-code">{draft.part_number}</p>
            {draft.unregistered ? (
              <p className="keyence-scanner-warn">
                未登録商品です。マスタに無いコードです。
              </p>
            ) : (
              <>
                <p className="keyence-scanner-result-label">商品名</p>
                <p className="keyence-scanner-result-name">{draft.product?.name}</p>
                <p className="keyence-scanner-result-meta">
                  現在庫: {currentQty}
                  {draft.product?.shelf_code
                    ? ` ／ 棚番: ${draft.product.shelf_code}`
                    : ""}
                </p>
              </>
            )}

            <label htmlFor="camera-movement-type" className="access-label">
              区分
            </label>
            <select
              id="camera-movement-type"
              className="access-input w-full"
              value={draft.movement_type}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  movement_type: e.target.value as KeyenceMovementType,
                })
              }
            >
              <option value="in">入庫</option>
              <option value="out">出庫</option>
            </select>

            <AccessInput
              id="camera-quantity"
              label="数量"
              type="number"
              min={1}
              value={draft.quantity}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  quantity: Number(e.target.value),
                })
              }
              required
            />

            {!draft.unregistered && projected != null && (
              <p className="keyence-scanner-result-meta">
                反映後の予定在庫: {projected}
                {stockWarn ? " （在庫不足の恐れ）" : ""}
              </p>
            )}

            <div className="keyence-scanner-result-actions">
              <AccessButton variant="green" onClick={handleAdd}>
                一覧に追加
              </AccessButton>
              <AccessButton variant="orange" onClick={handleSkip}>
                読み直し
              </AccessButton>
            </div>
          </div>
        )}

        {staffReady && showManualFallback && (
          <div className="keyence-scanner-fallback">
            <AccessButton
              variant="blue"
              onClick={() => {
                closedRef.current = true;
                stopCamera();
                onRequestManual();
              }}
            >
              手動入力へ
            </AccessButton>
          </div>
        )}
      </div>
    </div>
  );
}
