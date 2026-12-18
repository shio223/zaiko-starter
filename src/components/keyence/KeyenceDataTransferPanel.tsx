"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { authedFetch } from "@/lib/api/authed-fetch";
import { AccessPanel } from "@/components/ui/AccessPanel";
import { AccessButton } from "@/components/ui/AccessButton";
import { KeyenceManualInputDialog } from "@/components/keyence/KeyenceManualInputDialog";
import {
  KeyenceBridgeError,
  receiveFromKeyenceBridge,
} from "@/lib/keyence/bridge-client";
import { manualApplyIdentity } from "@/lib/keyence/import-identity";
import { fetchProducts, isSupabaseConfigured } from "@/lib/supabase/client";
import { parseKeyenceLogText } from "@/lib/utils/keyence-parser";
import {
  applyKeyenceImport,
  createManualKeyenceRow,
  hashKeyenceFileContent,
  inspectKeyenceFile,
  isKeyenceFileAlreadyImported,
  validateKeyenceRows,
} from "@/lib/utils/keyence-import";
import { downloadKeyenceResultTemplate } from "@/lib/utils/product-export";
import { formatSupabaseError } from "@/lib/utils/supabase-error";
import {
  KEYENCE_DUPLICATE_FILE_MESSAGE,
  type KeyenceApplyFailure,
  type KeyenceApplyResult,
  type KeyenceImportRow,
  type KeyenceImportStep,
  type KeyenceMovementType,
  type KeyenceRowIssue,
  type KeyenceValidationResult,
} from "@/lib/types/keyence-import";
import {
  PROCESS_STATUS_MESSAGES,
  ProcessStatusBanner,
} from "@/components/ui/ProcessStatusBanner";

/** ZXing を含むカメラUIは開いたときだけ読み込む（Edge83 既存画面への影響を避ける） */
const KeyenceCameraScanDialog = dynamic(
  () =>
    import("@/components/keyence/KeyenceCameraScanDialog").then(
      (m) => m.KeyenceCameraScanDialog
    ),
  { ssr: false }
);

function getRowIssues(
  rowId: string,
  issues: KeyenceRowIssue[]
): KeyenceRowIssue[] {
  return issues.filter((i) => i.rowId === rowId);
}

const READY_MESSAGE =
  "BT-600を通信ユニットにしっかりセットして、「BT-600から受信」ボタンをクリックしてください。";

function movementLabel(row: KeyenceImportRow): string {
  if (row.mode === 3) return "棚卸";
  if (row.movement_type === "in") return "入庫";
  if (row.movement_type === "out") return "出庫";
  return "-";
}

/** KEYENCE BT-600 データ転送パネル（Access風） */
export function KeyenceDataTransferPanel() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<KeyenceImportStep>("ready");
  const [statusMessage, setStatusMessage] = useState(READY_MESSAGE);
  const [receiving, setReceiving] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileContentHash, setFileContentHash] = useState<string | null>(null);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [rows, setRows] = useState<KeyenceImportRow[]>([]);
  const [validation, setValidation] = useState<KeyenceValidationResult | null>(
    null
  );
  const [applyResult, setApplyResult] = useState<KeyenceApplyResult | null>(
    null
  );
  const [priorFailures, setPriorFailures] = useState<KeyenceApplyFailure[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  /** 品番 → 現在庫（プレビューの予定在庫表示用。確定前の表示のみ） */
  const [stockByPart, setStockByPart] = useState<Record<string, number>>({});
  /** 確定済み手動／カメラ行（再確定時の二重登録防止） */
  const appliedManualIdsRef = useRef<Set<string>>(new Set());
  const confirmingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const preload = () => {
      if (cancelled) return;
      const ua = navigator.userAgent || "";
      const edge = /(?:Edg|Edge)\/(\d+)/.exec(ua);
      const skipLegacy =
        /Windows NT 6\.1/.test(ua) ||
        /MSIE |Trident\//.test(ua) ||
        Boolean(edge && Number(edge[1]) <= 83);
      if (skipLegacy || !navigator.mediaDevices?.getUserMedia) return;
      void import("@/lib/barcode/scan-client")
        .then((mod) => {
          if (cancelled || !mod.shouldPreloadBarcodeScanner()) return;
          void mod.preloadBarcodeScanner().catch(() => undefined);
          void import("@/components/keyence/KeyenceCameraScanDialog");
        })
        .catch(() => undefined);
    };
    const idle = (
      window as Window & {
        requestIdleCallback?: (
          cb: () => void,
          opts?: { timeout: number }
        ) => number;
        cancelIdleCallback?: (id: number) => void;
      }
    ).requestIdleCallback;
    if (typeof idle === "function") {
      const id = idle(preload, { timeout: 1500 });
      return () => {
        cancelled = true;
        (
          window as Window & { cancelIdleCallback?: (id: number) => void }
        ).cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(preload, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const rowsRef = useRef(rows);
  const stepRef = useRef(step);
  rowsRef.current = rows;
  stepRef.current = step;

  const hasUnconfirmedTransfer = () => {
    const currentRows = rowsRef.current;
    const currentStep = stepRef.current;
    if (currentRows.length === 0) return false;
    if (currentStep === "done") {
      return currentRows.some(
        (row) =>
          row.source === "manual" && !appliedManualIdsRef.current.has(row.id)
      );
    }
    return true;
  };

  const confirmDiscardUnconfirmed = () => {
    if (!hasUnconfirmedTransfer()) return true;
    return window.confirm(
      "未確定の入出庫データがあります。画面を離れると破棄されます。よろしいですか？"
    );
  };

  const leaveDataTransfer = () => {
    if (!confirmDiscardUnconfirmed()) return;
    router.push("/menu");
  };

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnconfirmedTransfer()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const resetState = useCallback(() => {
    setStep("ready");
    setStatusMessage(READY_MESSAGE);
    setFileName(null);
    setFileContent(null);
    setFileContentHash(null);
    setParseErrors([]);
    setRows([]);
    setValidation(null);
    setApplyResult(null);
    setPriorFailures([]);
    setError(null);
    setStockByPart({});
    appliedManualIdsRef.current = new Set();
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const runValidation = useCallback(
    async (
      targetRows: KeyenceImportRow[],
      hash: string,
      alreadyImported: boolean
    ) => {
      const [result, products] = await Promise.all([
        validateKeyenceRows(targetRows, {
          fileContentHash: hash,
          alreadyImported,
        }),
        fetchProducts().catch(() => []),
      ]);
      const stock: Record<string, number> = {};
      for (const p of products) {
        stock[p.part_number] = p.quantity;
      }
      setStockByPart(stock);
      setValidation(result);
      setRows(result.rows);
      setStep("preview");
      if (alreadyImported) {
        setStatusMessage(KEYENCE_DUPLICATE_FILE_MESSAGE);
        setError(KEYENCE_DUPLICATE_FILE_MESSAGE);
      } else {
        setStatusMessage(
          `${PROCESS_STATUS_MESSAGES.importDone} ${result.rows.length} 件（有効 ${result.validCount} / 未登録 ${result.unregisteredCount} / 棚卸スキップ ${result.mode3Count} / エラー ${result.errorCount} / 警告 ${result.warningCount}）`
        );
      }
      return result;
    },
    []
  );

  /**
   * ログ文字列 → 解析 → ハッシュ → 取込済み確認 → 検証 → プレビュー。
   * ファイル選択・BT-600 受信の共通処理。ここでは在庫・DB を更新しない。
   */
  const analyzeLogText = async (text: string, sourceFileName: string) => {
    const parsed = parseKeyenceLogText(text, sourceFileName);
    const hash = await hashKeyenceFileContent(parsed.rawText);
    const inspection = await inspectKeyenceFile(hash);

    setFileName(parsed.fileName);
    setFileContent(parsed.rawText);
    setFileContentHash(hash);
    setParseErrors(parsed.parseErrors);
    setPriorFailures(inspection.failures);

    if (parsed.rows.length === 0) {
      setStep("ready");
      setStatusMessage("取り込めるデータがありません。");
      setError(
        parsed.parseErrors.join(" ") || "ファイルに有効なデータがありません。"
      );
      return;
    }

    setRows(parsed.rows);
    await runValidation(parsed.rows, hash, inspection.alreadyImported);
    if (inspection.retryable) {
      setError(null);
      setStatusMessage(
        `前回失敗した ${inspection.failures.length} 件だけ再処理できます。成功済みの行は再登録しません。`
      );
    }
  };

  /** 確認ダイアログなしで受信開始 → 処理中表示 → プレビュー */
  const handleBridgeReceive = async () => {
    if (receiving || step === "parsing" || step === "applying") {
      return;
    }
    if (!isSupabaseConfigured()) {
      setError("Supabase（Zaiko＋）が未設定です。");
      return;
    }

    setReceiving(true);
    resetState();
    setStatusMessage(
      `${PROCESS_STATUS_MESSAGES.importing} BT-600を通信ユニットにセットしたままお待ちください。`
    );

    try {
      const received = await receiveFromKeyenceBridge();
      setStep("parsing");
      setStatusMessage(
        `${PROCESS_STATUS_MESSAGES.importing} 受信データを解析中: ${received.fileName}`
      );
      await analyzeLogText(received.content, received.fileName);
    } catch (err) {
      setStep("ready");
      if (err instanceof KeyenceBridgeError) {
        setError(
          `${err.message} 「BT-600から受信」をもう一度押して再試行してください。`
        );
        setStatusMessage(READY_MESSAGE);
      } else {
        setError(
          `${err instanceof Error ? err.message : "受信したデータの解析に失敗しました。"} 「BT-600から受信」または「ファイルから取り込み」で再試行してください。`
        );
        setStatusMessage("データの取り込みに失敗しました。再試行してください。");
      }
    } finally {
      setReceiving(false);
    }
  };

  const handleFileSelect = async (file: File) => {
    if (receiving || step === "parsing" || step === "applying") {
      return;
    }
    if (!isSupabaseConfigured()) {
      setError("Supabase（Zaiko＋）が未設定です。");
      return;
    }

    try {
      setStep("parsing");
      setError(null);
      setApplyResult(null);
      setStatusMessage(
        `${PROCESS_STATUS_MESSAGES.importing} ファイルを解析中: ${file.name}`
      );

      const text = await file.text();
      await analyzeLogText(text, file.name);
    } catch (err) {
      setStep("ready");
      setError(
        `${err instanceof Error ? err.message : "ファイル解析に失敗しました。"} 「ファイルから取り込み」で再試行してください。`
      );
      setStatusMessage("データの取り込みに失敗しました。再試行してください。");
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const ensureSessionMeta = async (label: string) => {
    setFileName(fileName ?? label);
    if (!fileContentHash) {
      const hash = await hashKeyenceFileContent(`${label}:${Date.now()}`);
      setFileContentHash(hash);
      return hash;
    }
    return fileContentHash;
  };

  const handleManualAdd = async (
    input: Pick<
      KeyenceImportRow,
      | "part_number"
      | "product_name"
      | "shelf_code"
      | "movement_type"
      | "quantity"
      | "memo"
    >
  ) => {
    const manualRow = createManualKeyenceRow(input);
    const nextRows = [...rows, manualRow];
    setShowManual(false);
    const hash = await ensureSessionMeta("手動入力");
    await runValidation(nextRows, hash, validation?.alreadyImported ?? false);
  };

  const handleCameraAdd = async (
    input: Pick<
      KeyenceImportRow,
      | "part_number"
      | "product_name"
      | "shelf_code"
      | "movement_type"
      | "quantity"
      | "memo"
      | "staff_code"
    >
  ) => {
    const staffCode = (input.staff_code ?? "").trim();
    if (!staffCode) {
      setError("カメラ読取の担当者番号が未入力です。");
      return;
    }
    const cameraRow = createManualKeyenceRow({
      ...input,
      staff_code: staffCode,
    });
    const nextRows = [...rows, cameraRow];
    const hash = await ensureSessionMeta("カメラ読取");
    await runValidation(nextRows, hash, validation?.alreadyImported ?? false);
  };

  const updateManualRow = async (
    rowId: string,
    patch: {
      movement_type?: KeyenceMovementType;
      quantity?: number;
    }
  ) => {
    const nextRows = rows.map((row) => {
      if (row.id !== rowId || row.source !== "manual") return row;
      const movement_type = patch.movement_type ?? row.movement_type;
      const quantity = patch.quantity ?? row.quantity;
      const mode =
        movement_type === "in" ? 1 : movement_type === "out" ? 2 : row.mode;
      return { ...row, movement_type, quantity, mode };
    });
    const hash =
      fileContentHash ?? (await hashKeyenceFileContent(`edit:${Date.now()}`));
    if (!fileContentHash) setFileContentHash(hash);
    await runValidation(nextRows, hash, validation?.alreadyImported ?? false);
  };

  const deleteManualRow = async (rowId: string) => {
    const nextRows = rows.filter((row) => row.id !== rowId);
    appliedManualIdsRef.current.delete(rowId);
    if (nextRows.length === 0) {
      setRows([]);
      setValidation(null);
      setStep("ready");
      setStatusMessage(READY_MESSAGE);
      return;
    }
    const hash =
      fileContentHash ?? (await hashKeyenceFileContent(`del:${Date.now()}`));
    if (!fileContentHash) setFileContentHash(hash);
    await runValidation(nextRows, hash, validation?.alreadyImported ?? false);
  };

  const handleConfirmApply = async () => {
    if (confirmingRef.current || !validation || step === "applying") return;
    confirmingRef.current = true;
    try {
    if (!validation) return;

    if (validation.alreadyImported && fileContent) {
      setError(KEYENCE_DUPLICATE_FILE_MESSAGE);
      return;
    }

    const hasFile = Boolean(fileContent && fileContentHash && fileName);
    const hasManualPending = rows.some(
      (r) =>
        r.source === "manual" &&
        !appliedManualIdsRef.current.has(r.id) &&
        (r.mode === 1 || r.mode === 2)
    );

    if (!hasFile && !hasManualPending) {
      setError("反映できるデータがありません。");
      return;
    }

    // 確定直前に最新マスタで再検証
    const hash =
      fileContentHash ?? (await hashKeyenceFileContent(`confirm:${Date.now()}`));
    const fresh = await runValidation(
      rows,
      hash,
      hasFile ? await isKeyenceFileAlreadyImported(hash) : false
    );

    if (fresh.alreadyImported && hasFile) {
      setError(KEYENCE_DUPLICATE_FILE_MESSAGE);
      return;
    }

    if (fresh.validCount === 0 && fresh.mode3Count === 0 && !hasManualPending) {
      const proceed = window.confirm(
        "在庫反映できる行がありません。未登録の保存と監査ログのみ行います。よろしいですか？"
      );
      if (!proceed) return;
    } else if (fresh.unregisteredCount > 0 || fresh.mode3Count > 0) {
      const proceed = window.confirm(
        `有効 ${fresh.validCount} 件を在庫へ反映します。\n未登録 ${fresh.unregisteredCount} 件 / 棚卸スキップ ${fresh.mode3Count} 件は在庫変更しません。\nよろしいですか？`
      );
      if (!proceed) return;
    } else {
      const proceed = window.confirm(
        `${fresh.validCount} 件を在庫へ反映します。よろしいですか？`
      );
      if (!proceed) return;
    }

    try {
      setStep("applying");
      setStatusMessage(
        `${PROCESS_STATUS_MESSAGES.importing} 在庫へ反映しています…`
      );
      setError(null);

      let result: KeyenceApplyResult = {
        success: 0,
        alreadyApplied: 0,
        unregistered: 0,
        mode3Skipped: 0,
        failed: 0,
        skippedOther: 0,
        errors: [],
        failures: [],
      };

      if (hasFile && fileContent && fileContentHash && fileName) {
        result = await applyKeyenceImport({
          fileName,
          fileContent,
          fileContentHash,
        });

        if (result.rejectedDuplicate) {
          setApplyResult(result);
          setStep("preview");
          setError(KEYENCE_DUPLICATE_FILE_MESSAGE);
          setStatusMessage(KEYENCE_DUPLICATE_FILE_MESSAGE);
          return;
        }
      }

      // プレビュー上の手動／カメラ行は個別に入出庫APIへ（成功済みIDは再送しない）
      const errorRowIds = new Set(
        fresh.issues
          .filter((i) => i.level === "error")
          .map((i) => i.rowId)
      );
      for (const row of fresh.rows) {
        if (row.source !== "manual") continue;
        if (appliedManualIdsRef.current.has(row.id)) continue;
        if (errorRowIds.has(row.id)) continue;
        if (row.mode !== 1 && row.mode !== 2) continue;
        if (!row.part_number || !row.movement_type || row.quantity == null) {
          continue;
        }
        try {
          const res = await authedFetch("/api/inventory/transactions", {
            method: "POST",
            body: JSON.stringify({
              partNumber: row.part_number,
              transactionType: row.movement_type,
              quantity: row.quantity,
              staffCode: row.staff_code || null,
              comment: row.memo || "KEYENCE手動入力",
              idempotencyKey: manualApplyIdentity(row.id).fileHash,
            }),
          });
          const json = (await res.json()) as { error?: string; alreadyApplied?: boolean };
          if (!res.ok) {
            const message = json.error ?? "失敗";
            result.failed += 1;
            result.errors.push(`手動:${row.part_number}: ${message}`);
            result.failures.push({
              lineNumber: row.lineNumber,
              partNumber: row.part_number,
              message,
            });
          } else if (json.alreadyApplied) {
            result.alreadyApplied += 1;
            appliedManualIdsRef.current.add(row.id);
          } else {
            result.success += 1;
            appliedManualIdsRef.current.add(row.id);
          }
        } catch (manualErr) {
          const message = manualErr instanceof Error ? manualErr.message : "失敗";
          result.failed += 1;
          result.errors.push(`手動:${row.part_number}: ${message}`);
          result.failures.push({
            lineNumber: row.lineNumber,
            partNumber: row.part_number,
            message,
          });
        }
      }

      setApplyResult(result);
      setStep("done");
      setPriorFailures(result.failures);
      setStatusMessage(
        `${PROCESS_STATUS_MESSAGES.stockApplied} 新規 ${result.success} 件 / 反映済み ${result.alreadyApplied} 件 / 未登録 ${result.unregistered} 件 / 棚卸スキップ ${result.mode3Skipped} 件 / エラー ${result.failed} 件`
      );
    } catch (err) {
      setError(
        `${formatSupabaseError(err)} 「確定して反映」で再試行してください。`
      );
      setStep("preview");
      setStatusMessage("在庫への反映に失敗しました。再試行してください。");
    }
    } finally {
      confirmingRef.current = false;
    }
  };

  const busy = receiving || step === "parsing" || step === "applying";
  const issues = validation?.issues ?? [];
  const confirmDisabled =
    !validation ||
    step === "applying" ||
    (Boolean(fileContent) && validation.alreadyImported) ||
    (validation.validCount === 0 &&
      !rows.some(
        (r) =>
          r.source === "manual" &&
          !appliedManualIdsRef.current.has(r.id) &&
          (r.mode === 1 || r.mode === 2) &&
          r.part_number &&
          r.movement_type &&
          r.quantity != null
      ));

  return (
    <>
      <AccessPanel title="KEYENCE BT-600 データ転送" className="keyence-panel">
        <p className="keyence-guide text-sm mb-3">
          BT-600を通信ユニットにしっかりセットして、「BT-600から受信」ボタンをクリックしてください。
        </p>
        <ProcessStatusBanner
          className="mb-3 keyence-status"
          tone={
            error
              ? "error"
              : step === "done"
                ? "success"
                : receiving || step === "parsing" || step === "applying"
                  ? "progress"
                  : step === "preview"
                    ? "success"
                    : "info"
          }
        >
          {statusMessage}
        </ProcessStatusBanner>

        <div className="page-header-actions mb-1">
          <AccessButton
            variant="green"
            onClick={handleBridgeReceive}
            disabled={busy}
            aria-busy={receiving}
          >
            {receiving ? "BT-600から受信中…" : "BT-600から受信"}
          </AccessButton>
          <AccessButton
            variant="blue"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
          >
            ファイルから取り込み
          </AccessButton>
          <AccessButton
            variant="blue"
            onClick={() => setShowManual(true)}
            disabled={busy}
          >
            手動入力
          </AccessButton>
          <AccessButton variant="blue" onClick={leaveDataTransfer}>
            メインメニューへ
          </AccessButton>
          <AccessButton variant="orange" onClick={leaveDataTransfer}>
            閉じる
          </AccessButton>
          <AccessButton
            variant="blue"
            onClick={() => setShowCamera(true)}
            disabled={busy}
          >
            カメラで読み取り
          </AccessButton>
          {(step === "preview" || step === "done") && (
            <AccessButton
              variant="orange"
              onClick={() => {
                if (!confirmDiscardUnconfirmed()) return;
                resetState();
              }}
              disabled={busy}
            >
              リセット
            </AccessButton>
          )}
        </div>
        <p className="text-xs mb-3 text-gray-700">
          ※ 受信・読取しただけでは在庫は変わりません。内容を確認して「確定して反映」を押したときに反映されます。
          <br />
          ※ うまく受信できない場合は「ファイルから取り込み」で、
          {"C:\\BT_WEB_RECV\\RECEIVED"} に保存されたファイルを選んで取り込めます。
          <br />
          <button
            type="button"
            className="underline text-blue-800"
            onClick={downloadKeyenceResultTemplate}
          >
            仮テンプレートをダウンロード
          </button>
          （ファイル取込の動作確認用サンプル）
        </p>

        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              handleFileSelect(file);
            }
          }}
        />

        {fileName && (
          <p className="text-sm mb-2">
            ファイル: {fileName}
            {validation && (
              <span>
                {" "}
                / 重複グループ: {validation.duplicateGroups.length} 件
              </span>
            )}
          </p>
        )}

        {parseErrors.length > 0 && (
          <div className="access-panel mb-3 border-2 border-orange-500 p-3 text-sm">
            <p className="font-bold mb-1">解析メモ</p>
            <ul>
              {parseErrors.map((msg) => (
                <li key={msg}>{msg}</li>
              ))}
            </ul>
          </div>
        )}

        {error && (
          <div className="access-panel mb-3 border-2 border-red-600 p-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {step === "preview" && validation && (
          <div className="mb-3">
            <AccessButton
              variant="green"
              onClick={handleConfirmApply}
              disabled={confirmDisabled}
            >
              確定して反映
            </AccessButton>
          </div>
        )}

        {(step === "preview" || step === "done") && rows.length > 0 && (
          <div className="table-scroll-wrapper access-panel keyence-preview-scroll">
            <table className="access-table keyence-preview-table">
              <thead>
                <tr>
                  <th>行</th>
                  <th>品番</th>
                  <th>品名</th>
                  <th>棚番</th>
                  <th>区分</th>
                  <th>数量</th>
                  <th>現在庫</th>
                  <th>予定在庫</th>
                  <th>備考</th>
                  <th>状態</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const rowIssues = getRowIssues(row.id, issues);
                  const hasError = rowIssues.some((i) => i.level === "error");
                  const hasWarning = rowIssues.some(
                    (i) => i.level === "warning" || i.level === "info"
                  );
                  const current =
                    row.part_number in stockByPart
                      ? stockByPart[row.part_number]
                      : null;
                  const projected =
                    current == null
                      ? null
                      : (() => {
                          let qty = current;
                          for (const r of rows) {
                            if (r.part_number !== row.part_number) continue;
                            if (r.mode === 3) continue;
                            if (r.quantity == null || r.quantity <= 0) continue;
                            if (r.movement_type === "in") qty += r.quantity;
                            else if (r.movement_type === "out") qty -= r.quantity;
                            if (r.id === row.id) return qty;
                          }
                          return qty;
                        })();
                  const canEdit =
                    row.source === "manual" &&
                    step === "preview" &&
                    !busy &&
                    !appliedManualIdsRef.current.has(row.id);

                  return (
                    <tr
                      key={row.id}
                      className={
                        hasError
                          ? "row-import-error"
                          : hasWarning
                            ? "row-import-warning"
                            : ""
                      }
                    >
                      <td>{row.lineNumber || "手動"}</td>
                      <td className="break-all">{row.part_number}</td>
                      <td>{row.product_name}</td>
                      <td>{row.shelf_code}</td>
                      <td>
                        {canEdit ? (
                          <select
                            className="access-input"
                            value={row.movement_type ?? "in"}
                            onChange={(e) =>
                              void updateManualRow(row.id, {
                                movement_type: e.target
                                  .value as KeyenceMovementType,
                              })
                            }
                            aria-label="区分"
                          >
                            <option value="in">入庫</option>
                            <option value="out">出庫</option>
                          </select>
                        ) : (
                          movementLabel(row)
                        )}
                      </td>
                      <td className="text-right">
                        {canEdit ? (
                          <input
                            type="number"
                            min={1}
                            className="access-input w-16 text-right"
                            defaultValue={row.quantity ?? 1}
                            key={`${row.id}-${row.quantity}`}
                            onBlur={(e) => {
                              const next = Number(e.target.value);
                              if (
                                !Number.isFinite(next) ||
                                next === row.quantity
                              ) {
                                return;
                              }
                              void updateManualRow(row.id, { quantity: next });
                            }}
                            aria-label="数量"
                          />
                        ) : (
                          (row.quantity ?? "-")
                        )}
                      </td>
                      <td className="text-right">
                        {current == null ? "-" : current}
                      </td>
                      <td className="text-right">
                        {projected == null ? "-" : projected}
                      </td>
                      <td>
                        {row.staff_code
                          ? `担当:${row.staff_code}${row.memo ? ` / ${row.memo}` : ""}`
                          : row.memo}
                      </td>
                      <td className="text-xs">
                        {appliedManualIdsRef.current.has(row.id)
                          ? "反映済"
                          : rowIssues.length === 0
                            ? "OK"
                            : rowIssues.map((i) => i.message).join(" / ")}
                      </td>
                      <td>
                        {canEdit ? (
                          <AccessButton
                            variant="orange"
                            className="text-xs"
                            onClick={() => void deleteManualRow(row.id)}
                          >
                            削除
                          </AccessButton>
                        ) : (
                          "-"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {applyResult && (
          <AccessPanel title="取り込み結果" className="mt-3">
            <p className="text-sm">
              新規反映: {applyResult.success} 件 / 反映済み: {applyResult.alreadyApplied}{" "}
              件 / 未登録: {applyResult.unregistered} 件 / 棚卸スキップ:{" "}
              {applyResult.mode3Skipped} 件 / エラー: {applyResult.failed} 件
            </p>
            {applyResult.failures.length > 0 && (
              <div className="mt-2 max-h-40 overflow-y-auto text-sm text-red-700">
                <p className="font-bold">失敗した行</p>
                <ul>
                  {applyResult.failures.map((failure) => (
                    <li key={`${failure.lineNumber}-${failure.partNumber}-${failure.message}`}>
                      {failure.lineNumber > 0 ? `${failure.lineNumber}行目` : "手動"}{" "}
                      {failure.partNumber ? `品番 ${failure.partNumber}` : ""}: {failure.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </AccessPanel>
        )}

        {priorFailures.length > 0 && !applyResult && (
          <AccessPanel title="前回失敗した行" className="mt-3">
            <ul className="max-h-40 overflow-y-auto text-sm text-red-700">
              {priorFailures.map((failure) => (
                <li key={`${failure.lineNumber}-${failure.partNumber}-${failure.message}`}>
                  {failure.lineNumber}行目 {failure.partNumber ? `品番 ${failure.partNumber}` : ""}: {failure.message}
                </li>
              ))}
            </ul>
          </AccessPanel>
        )}

        <p className="text-xs mt-3 text-gray-700">
          ※ INOUT_LOG（mode1入庫 / mode2出庫）を取り込みます。mode3（棚卸）は対象外です。
        </p>
      </AccessPanel>

      {showManual && (
        <KeyenceManualInputDialog
          onAdd={handleManualAdd}
          onCancel={() => setShowManual(false)}
        />
      )}

      {showCamera && (
        <KeyenceCameraScanDialog
          existingRows={rows}
          onAdd={(payload) => {
            void handleCameraAdd(payload);
          }}
          onClose={() => setShowCamera(false)}
          onRequestManual={() => {
            setShowCamera(false);
            setShowManual(true);
          }}
        />
      )}
    </>
  );
}
