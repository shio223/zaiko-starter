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

export type CameraScanAddPayload = {
  part_number: string;
  product_name: string;
  shelf_code: string;
  movement_type: KeyenceMovementType;
  quantity: number;
  memo: string;
};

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
  const acceptingRef = useRef(true);
  const lastScanRef = useRef<{ code: string; at: number } | null>(null);

  const [cameraOk, setCameraOk] = useState(false);
  const [cameraChecked, setCameraChecked] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [status, setStatus] = useState("バーコードを枠内にかざしてください");
  const [movementType, setMovementType] = useState<KeyenceMovementType>("in");
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const scanApiRef = useRef<typeof import("@/lib/barcode/scan-client") | null>(
    null
  );
  const torchOnRef = useRef(false);
  torchOnRef.current = torchOn;

  const stopCamera = useCallback(() => {
    controlsRef.current?.stop();
    controlsRef.current = null;
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const scanApi = await import("@/lib/barcode/scan-client");
        if (cancelled) return;
        scanApiRef.current = scanApi;
        const ok = scanApi.canUseBarcodeCamera();
        setCameraOk(ok);
        setCameraChecked(true);
        if (!ok) {
          setLoadingProducts(false);
          return;
        }
        const products = await fetchProducts();
        if (cancelled) return;
        productsRef.current = new Map(products.map((p) => [p.part_number, p]));
      } catch {
        if (!cancelled) {
          setCameraError("カメラ／商品マスタの準備に失敗しました。");
          setCameraChecked(true);
        }
      } finally {
        if (!cancelled) setLoadingProducts(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!cameraOk || loadingProducts || draft) return;
    let cancelled = false;
    const video = videoRef.current;
    if (!video) return;

    acceptingRef.current = true;
    setStatus("バーコードを枠内にかざしてください");

    (async () => {
      try {
        const scanApi =
          scanApiRef.current ?? (await import("@/lib/barcode/scan-client"));
        scanApiRef.current = scanApi;
        if (cancelled) return;
        const controls = await scanApi.startLiveBarcodeScan(
          video,
          (result) => {
            if (!acceptingRef.current || cancelled) return;
            const last = lastScanRef.current;
            if (
              last &&
              last.code === result.text &&
              Date.now() - last.at < SAME_CODE_COOLDOWN_MS
            ) {
              return;
            }
            acceptingRef.current = false;
            lastScanRef.current = { code: result.text, at: Date.now() };
            playScanSuccessFeedback();
            const product = productsRef.current.get(result.text) ?? null;
            setDraft({
              part_number: result.text,
              product,
              unregistered: !product,
              movement_type: movementType,
              quantity: 1,
            });
            setStatus("内容を確認して一覧に追加してください");
            stopCamera();
          },
          (message) => {
            if (!cancelled) setCameraError(message);
          }
        );
        if (cancelled) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
        const detectTorch = () => {
          if (cancelled || controlsRef.current !== controls) return;
          const supported = controls.isTorchSupported();
          setTorchSupported(supported);
          if (supported && torchOnRef.current) {
            void controls.setTorch(true);
          }
        };
        detectTorch();
        window.setTimeout(detectTorch, 400);
      } catch (err) {
        if (!cancelled) {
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
      }
    })();

    return () => {
      cancelled = true;
      stopCamera();
    };
    // movementType 変更ではカメラをやり直さない（追加後に再開）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraOk, loadingProducts, draft, stopCamera]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const handleAdd = () => {
    if (!draft) return;
    if (draft.quantity <= 0) {
      setStatus("数量は1以上で入力してください。");
      return;
    }
    onAdd({
      part_number: draft.part_number,
      product_name: draft.product?.name ?? "",
      shelf_code: draft.product?.shelf_code ?? "",
      movement_type: draft.movement_type,
      quantity: draft.quantity,
      memo: "カメラ読取",
    });
    setMovementType(draft.movement_type);
    lastScanRef.current = { code: draft.part_number, at: Date.now() };
    setDraft(null);
    acceptingRef.current = true;
    setStatus("追加しました。次のバーコードをかざしてください");
  };

  const handleSkip = () => {
    setDraft(null);
    acceptingRef.current = true;
    setStatus("バーコードを枠内にかざしてください");
  };

  const toggleTorch = async () => {
    const next = !torchOn;
    const ok = await controlsRef.current?.setTorch(next);
    if (ok) setTorchOn(next);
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
            {status}
          </p>
          <div className="keyence-scanner-top-actions">
            {torchSupported && !draft && (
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
              onClick={() => {
                stopCamera();
                onClose();
              }}
            >
              閉じる
            </button>
          </div>
        </div>

        {cameraChecked && !cameraOk && (
          <div className="keyence-scanner-message">
            この端末ではカメラを使えません。手動入力をご利用ください。
          </div>
        )}

        {cameraError && (
          <div className="keyence-scanner-message keyence-scanner-message-error">
            {cameraError}
          </div>
        )}

        {cameraOk && !draft && (
          <div className="keyence-scanner-stage">
            <video
              ref={videoRef}
              className="keyence-scanner-video"
              muted
              playsInline
              autoPlay
            />
            <div className="keyence-scanner-guide" aria-hidden>
              <div className="keyence-scanner-frame">
                <span className="keyence-scanner-line" />
              </div>
            </div>
          </div>
        )}

        {draft && (
          <div className="keyence-scanner-result">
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

        {showManualFallback && (
          <div className="keyence-scanner-fallback">
            <AccessButton
              variant="blue"
              onClick={() => {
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
