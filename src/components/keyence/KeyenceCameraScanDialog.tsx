"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AccessButton } from "@/components/ui/AccessButton";
import { AccessInput } from "@/components/ui/AccessInput";
import { AccessPanel } from "@/components/ui/AccessPanel";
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

export function KeyenceCameraScanDialog({
  existingRows,
  onAdd,
  onClose,
  onRequestManual,
}: KeyenceCameraScanDialogProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const controlsRef = useRef<LiveScanControls | null>(null);
  const productsRef = useRef<Map<string, Product>>(new Map());
  const acceptingRef = useRef(true);

  const [cameraOk, setCameraOk] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [status, setStatus] = useState("バーコードを枠内に合わせてください");
  const [movementType, setMovementType] = useState<KeyenceMovementType>("in");
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [busyDecode, setBusyDecode] = useState(false);
  const scanApiRef = useRef<typeof import("@/lib/barcode/scan-client") | null>(
    null
  );

  const stopCamera = useCallback(() => {
    controlsRef.current?.stop();
    controlsRef.current = null;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const scanApi = await import("@/lib/barcode/scan-client");
        if (cancelled) return;
        scanApiRef.current = scanApi;
        setCameraOk(scanApi.canUseBarcodeCamera());
        const products = await fetchProducts();
        if (cancelled) return;
        productsRef.current = new Map(products.map((p) => [p.part_number, p]));
      } catch {
        if (!cancelled) {
          setCameraError("カメラ／商品マスタの準備に失敗しました。");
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
    setStatus("バーコードを枠内に合わせてください");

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
            acceptingRef.current = false;
            playScanSuccessFeedback();
            const product = productsRef.current.get(result.text) ?? null;
            setDraft({
              part_number: result.text,
              product,
              unregistered: !product,
              movement_type: movementType,
              quantity: 1,
            });
            setStatus("読み取りました。内容を確認して一覧に追加してください。");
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
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            err instanceof Error
              ? err.message
              : "カメラを起動できませんでした。"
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

  const handleImagePick = async (file: File | undefined) => {
    if (!file) return;
    setBusyDecode(true);
    setCameraError(null);
    try {
      acceptingRef.current = false;
      stopCamera();
      const scanApi =
        scanApiRef.current ?? (await import("@/lib/barcode/scan-client"));
      scanApiRef.current = scanApi;
      const decoded = await scanApi.decodeBarcodeFromImageFile(file);
      if (!decoded) {
        setStatus("画像からバーコードを読み取れませんでした。");
        acceptingRef.current = true;
        setDraft(null);
        return;
      }
      playScanSuccessFeedback();
      const product = productsRef.current.get(decoded.text) ?? null;
      setDraft({
        part_number: decoded.text,
        product,
        unregistered: !product,
        movement_type: movementType,
        quantity: 1,
      });
      setStatus("画像から読み取りました。内容を確認してください。");
    } finally {
      setBusyDecode(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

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
    setDraft(null);
    acceptingRef.current = true;
    setStatus("追加しました。次のバーコードを読み取れます。");
  };

  const handleSkip = () => {
    setDraft(null);
    acceptingRef.current = true;
    setStatus("スキップしました。次のバーコードを読み取れます。");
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

  return (
    <div
      className="dialog-overlay keyence-camera-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="keyence-camera-title"
    >
      <AccessPanel
        title="カメラで読み取り"
        className="dialog-panel keyence-camera-panel"
      >
        <p className="text-sm mb-2 keyence-status" id="keyence-camera-title">
          {status}
        </p>

        {!cameraOk && (
          <div className="access-panel mb-3 border-2 border-orange-500 p-3 text-sm">
            この端末ではカメラを使えません。手動入力をご利用ください。
          </div>
        )}

        {cameraError && (
          <div className="access-panel mb-3 border-2 border-red-600 p-3 text-sm text-red-700">
            {cameraError}
          </div>
        )}

        {cameraOk && !draft && (
          <div className="keyence-camera-viewport mb-3">
            <video
              ref={videoRef}
              className="keyence-camera-video"
              muted
              playsInline
              autoPlay
            />
            <div className="keyence-camera-frame" aria-hidden />
          </div>
        )}

        {draft && (
          <div className="access-panel mb-3 p-3 text-sm keyence-camera-draft">
            <p className="mb-2">
              <span className="font-bold">商品コード</span>
              <br />
              <span className="text-lg break-all">{draft.part_number}</span>
            </p>
            {draft.unregistered ? (
              <p className="mb-2 text-red-700 font-bold">
                未登録商品です。マスタに無いコードです。
              </p>
            ) : (
              <>
                <p className="mb-1">
                  <span className="font-bold">商品名</span>
                  <br />
                  {draft.product?.name}
                </p>
                <p className="mb-2">
                  <span className="font-bold">現在庫</span>: {currentQty}
                  {draft.product?.shelf_code
                    ? ` ／ 棚番: ${draft.product.shelf_code}`
                    : ""}
                </p>
              </>
            )}

            <div className="mb-2">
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
            </div>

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
              <p className="mb-2">
                <span className="font-bold">反映後の予定在庫</span>: {projected}
                {stockWarn && (
                  <span className="text-red-700 font-bold">
                    {" "}
                    （在庫不足の恐れ）
                  </span>
                )}
              </p>
            )}

            <div className="dialog-actions keyence-camera-actions">
              <AccessButton variant="green" onClick={handleAdd}>
                一覧に追加
              </AccessButton>
              <AccessButton variant="orange" onClick={handleSkip}>
                読み直し
              </AccessButton>
            </div>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => void handleImagePick(e.target.files?.[0])}
        />

        <div className="dialog-actions keyence-camera-actions flex-wrap">
          <AccessButton
            variant="blue"
            disabled={busyDecode || loadingProducts}
            onClick={() => fileInputRef.current?.click()}
          >
            写真・画像から読み取り
          </AccessButton>
          <AccessButton
            variant="blue"
            onClick={() => {
              stopCamera();
              onRequestManual();
            }}
          >
            手動入力へ
          </AccessButton>
          <AccessButton
            variant="orange"
            onClick={() => {
              stopCamera();
              onClose();
            }}
          >
            閉じる
          </AccessButton>
        </div>
      </AccessPanel>
    </div>
  );
}
