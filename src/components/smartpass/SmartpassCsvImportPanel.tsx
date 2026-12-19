"use client";

import { useEffect, useRef, useState } from "react";
import { AccessButton } from "@/components/ui/AccessButton";
import { AccessPanel } from "@/components/ui/AccessPanel";
import {
  ProcessStatusBanner,
  PROCESS_STATUS_MESSAGES,
} from "@/components/ui/ProcessStatusBanner";
import {
  decodeSmartpassCsvBytes,
  extractSmartpassCsv,
  SMARTPASS_CSV_MAX_BYTES,
  type SmartpassCsvExtract,
} from "@/lib/smartpass/csv-import";
import {
  createSmartpassImportRequestId,
  fetchAdminSession,
  previewSmartpassCsvImport,
  startSmartpassCsvImport,
  SmartpassCsvImportError,
  type SmartpassCsvPreview,
} from "@/lib/smartpass/import-client";

type Phase = "idle" | "checking" | "reading" | "importing" | "done" | "error";

export function SmartpassCsvImportPanel() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [adminReady, setAdminReady] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<Phase>("checking");
  const [error, setError] = useState<string | null>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [extract, setExtract] = useState<SmartpassCsvExtract | null>(null);
  const [preview, setPreview] = useState<SmartpassCsvPreview | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [resultText, setResultText] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAdminSession()
      .then((ok) => {
        if (cancelled) return;
        setAdminReady(ok);
        setPhase("idle");
      })
      .catch(() => {
        if (cancelled) return;
        setAdminReady(false);
        setPhase("idle");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const busy = phase === "checking" || phase === "reading" || phase === "importing";
  const canImport =
    !!preview &&
    !!extract &&
    preview.errorCount === 0 &&
    preview.conflictCount === 0 &&
    preview.newCount + preview.amountUpdateCount > 0 &&
    !!requestId &&
    !!preview.catalogStamp &&
    !busy &&
    phase !== "done";

  const handleFile = async (file: File) => {
    setError(null);
    setResultText(null);
    setPreview(null);
    setExtract(null);
    setRequestId(null);
    setFilename(file.name);
    setPhase("reading");

    try {
      if (file.size > SMARTPASS_CSV_MAX_BYTES) {
        throw new Error("CSVが大きすぎます。20MB以下のファイルを選んでください。");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const text = decodeSmartpassCsvBytes(bytes);
      const nextExtract = extractSmartpassCsv(text);
      const nextPreview = await previewSmartpassCsvImport(file.name, nextExtract);
      setExtract(nextExtract);
      setPreview(nextPreview);
      setRequestId(createSmartpassImportRequestId());
      setPhase("idle");
    } catch (err) {
      setPhase("error");
      setError(messageOf(err, "CSVを確認できませんでした。"));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleImport = async () => {
    if (!filename || !extract || !preview || !requestId || !canImport) return;
    setError(null);
    setResultText(null);
    setPhase("importing");
    try {
      const result = await startSmartpassCsvImport(
        filename,
        extract,
        requestId,
        preview.catalogStamp
      );
      setResultText(
        `新規 ${result.insertedCount} 件、金額更新 ${result.updatedCount} 件を登録しました。在庫一覧は、次に開いたときに現在の照合ルールで反映されます。`
      );
      setPhase("done");
    } catch (err) {
      setPhase("error");
      setError(messageOf(err, "取り込みに失敗しました。"));
    }
  };

  if (adminReady === false) {
    return (
      <AccessPanel title="CSV読み込み">
        <ProcessStatusBanner tone="error">
          取り込みは管理者だけが実行できます。
        </ProcessStatusBanner>
        <p className="text-sm mt-2">
          管理者ログインのあと、メインメニューの「CSV読み込み」へ戻ってください。
        </p>
        <div className="mt-3">
          <AccessButton href="/admin/login" variant="blue">
            管理者ログイン
          </AccessButton>
        </div>
      </AccessPanel>
    );
  }

  return (
    <div>
      <AccessPanel title="SmartPass CSV">
        <p className="text-sm mb-3">
          SmartPassからダウンロードしたCSVを選びます。取り込むのは親品番、型式番号、型式名称、標準金額、発注金額だけです。
          ファイルを選んだだけでは登録しません。
        </p>
        <div className="flex flex-wrap gap-2 mb-3">
          <AccessButton
            variant="orange"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy || adminReady !== true}
          >
            CSVファイルを選択
          </AccessButton>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleFile(file);
            }}
          />
        </div>

        {phase === "checking" && (
          <ProcessStatusBanner tone="progress">
            {PROCESS_STATUS_MESSAGES.loading}
          </ProcessStatusBanner>
        )}
        {phase === "reading" && (
          <ProcessStatusBanner tone="progress">
            CSVを読み込んでいます。お待ちください。
          </ProcessStatusBanner>
        )}
        {phase === "importing" && (
          <ProcessStatusBanner tone="progress">
            {PROCESS_STATUS_MESSAGES.importing}
          </ProcessStatusBanner>
        )}
        {phase === "done" && resultText && (
          <ProcessStatusBanner tone="success">{resultText}</ProcessStatusBanner>
        )}
        {error && <ProcessStatusBanner tone="error">{error}</ProcessStatusBanner>}
      </AccessPanel>

      {preview && (
        <AccessPanel title="取り込み前の確認" className="mt-3">
          <dl className="text-sm mb-3">
            <ConfirmRow label="ファイル名" value={preview.filename} />
            <ConfirmRow label="CSV総行数" value={`${preview.sourceRowCount} 件`} />
            <ConfirmRow label="新規登録件数" value={`${preview.newCount} 件`} />
            <ConfirmRow label="登録済み件数" value={`${preview.registeredCount} 件`} />
            <ConfirmRow label="金額更新件数" value={`${preview.amountUpdateCount} 件`} />
            <ConfirmRow label="重複件数" value={`${preview.duplicateCount} 件`} />
            <ConfirmRow label="エラー件数" value={`${preview.errorCount} 件`} />
            <ConfirmRow
              label="金額が競合している件数"
              value={`${preview.conflictCount} 件`}
            />
          </dl>

          {(!preview.hasStandardAmountColumn || !preview.hasOrderAmountColumn) && (
            <p className="text-sm mb-3">
              標準金額または発注金額の列がありません。既存の金額は維持し、新規で金額がない行は空のまま登録します。販売単価は使いません。
            </p>
          )}

          {preview.errorCount > 0 && (
            <IssueList
              title="エラー"
              items={preview.errors.map(
                (issue) => `${issue.line}行目: ${issue.message}`
              )}
            />
          )}
          {preview.conflictCount > 0 && (
            <IssueList
              title="金額の競合"
              items={preview.conflicts.map(
                (row) =>
                  `${row.parent_part_number} / ${row.model_number} / ${row.model_name}`
              )}
            />
          )}

          <p className="text-sm font-bold mb-2">抽出した5項目のプレビュー</p>
          <div className="table-scroll-wrapper mb-3">
            <table className="access-table">
              <thead>
                <tr>
                  <th>親品番</th>
                  <th>型式番号</th>
                  <th>型式名称</th>
                  <th>標準金額</th>
                  <th>発注金額</th>
                </tr>
              </thead>
              <tbody>
                {preview.preview.map((row) => (
                  <tr key={rowKey(row)}>
                    <td>{row.parent_part_number}</td>
                    <td>{row.model_number}</td>
                    <td>{row.model_name}</td>
                    <td>{formatAmounts(row.standard_amounts)}</td>
                    <td>{formatAmounts(row.order_amounts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {preview.updates.length > 0 && (
            <>
              <p className="text-sm font-bold mb-2">金額更新の変更前と変更後</p>
              <div className="table-scroll-wrapper mb-3">
                <table className="access-table">
                  <thead>
                    <tr>
                      <th>親品番</th>
                      <th>型式番号</th>
                      <th>型式名称</th>
                      <th>標準金額（前）</th>
                      <th>標準金額（後）</th>
                      <th>発注金額（前）</th>
                      <th>発注金額（後）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.updates.map((row) => (
                      <tr key={rowKey(row)}>
                        <td>{row.parent_part_number}</td>
                        <td>{row.model_number}</td>
                        <td>{row.model_name}</td>
                        <td>{formatAmount(row.before_standard_amount)}</td>
                        <td>{formatAmount(row.after_standard_amount)}</td>
                        <td>{formatAmount(row.before_order_amount)}</td>
                        <td>{formatAmount(row.after_order_amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {(preview.errorCount > 0 || preview.conflictCount > 0) && (
            <p className="text-sm mb-3">
              エラーまたは金額の競合があるため、取り込み開始はできません。
            </p>
          )}
          {preview.errorCount === 0 &&
            preview.conflictCount === 0 &&
            preview.newCount + preview.amountUpdateCount === 0 && (
              <p className="text-sm mb-3">
                追加または金額更新の対象がないため、取り込み開始はできません。
              </p>
            )}

          <AccessButton variant="orange" onClick={() => void handleImport()} disabled={!canImport}>
            取り込み開始
          </AccessButton>
        </AccessPanel>
      )}
    </div>
  );
}

function ConfirmRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="mb-1">
      <dt className="inline font-bold">{label}: </dt>
      <dd className="inline">{value}</dd>
    </div>
  );
}

function IssueList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mb-3">
      <p className="text-sm font-bold">{title}</p>
      <ul className="text-sm">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function formatAmounts(values: number[]): string {
  if (values.length === 0) return "";
  return values.map((value) => formatAmount(value)).join(" / ");
}

function formatAmount(value: number | null): string {
  if (value === null) return "";
  return String(value);
}

function rowKey(row: {
  parent_part_number: string;
  model_number: string;
  model_name: string;
}): string {
  return `${row.parent_part_number}\t${row.model_number}\t${row.model_name}`;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof SmartpassCsvImportError || error instanceof Error) {
    return error.message;
  }
  return fallback;
}
