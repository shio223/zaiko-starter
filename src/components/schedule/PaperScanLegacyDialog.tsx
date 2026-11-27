"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import type { LoggerMessage, Worker as OcrWorker } from "tesseract.js";
import type { ScheduleOcrFormDraft } from "@/components/schedule/ScheduleFormDialog";
import type { ScheduleMember } from "@/lib/types/schedule";
import { compareMembers } from "@/lib/utils/schedule";
import {
  parseScheduleOcrText,
  type ScheduleOcrDraft,
} from "@/lib/utils/schedule-ocr";

type PaperScanLegacyDialogProps = {
  onClose: () => void;
  /** 担当者の自動判定・選択用（有効な社員マスタ） */
  members: ScheduleMember[];
  /** 年なし日付の補完に使う年（月間予定の表示年） */
  defaultYear: number;
  /** 「予定登録へ」で確認済みの下書きを渡す */
  onRegister: (draft: ScheduleOcrFormDraft) => void;
};

/**
 * select      = 撮影 / 写真選択を待っている
 * preview     = 画像を選んで確認中
 * recognizing = ブラウザ内で文字を読み取り中
 * result      = 項目別の読み取り結果を確認・修正
 * error       = 読み取りに失敗した
 */
type ScanStep = "select" | "preview" | "recognizing" | "result" | "error";

type SelectedImage = {
  file: File;
  /** ブラウザ内だけで使うプレビュー用 URL（サーバーへは送らない） */
  url: string;
};

type OcrProgress = {
  /** 文字の読み取り本体に入ったか（それまではエンジン・言語データの準備中） */
  recognizing: boolean;
  percent: number;
  /** このポップアップで初めての読み取り（エンジン・言語データの準備がある） */
  firstRun: boolean;
};

type OcrResult = {
  text: string;
  confidence: number;
};

/** 英数字（型番など）＋日本語。罫線入りの書式では "jpn+eng" より項目名の取りこぼしが少ない */
const OCR_LANGUAGES = "eng+jpn";
/** LSTM のみ（言語データが小さく、精度も高い方式） */
const OCR_ENGINE_LSTM_ONLY = 1;

const SECONDARY_BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";
const PRIMARY_BUTTON_CLASS =
  "min-h-16 flex-1 rounded-xl bg-emerald-700 px-8 text-2xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60 sm:flex-none";
const INPUT_CLASS =
  "w-full max-w-full rounded-xl border-2 border-slate-300 bg-white px-4 py-3 text-xl focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200";
const LABEL_CLASS = "mb-1 block text-lg font-bold text-slate-800";

function CameraIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-8 w-8 shrink-0">
      <path
        d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="13.5" r="3.5" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function PhotoIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-8 w-8 shrink-0">
      <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="9" cy="9.5" r="1.8" fill="currentColor" />
      <path d="m4 18 5-5 3.5 3.5L15 14l5 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

function FieldNote({ note }: { note?: string }) {
  if (!note) {
    return null;
  }
  return (
    <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-base font-bold text-amber-900">
      {note}
    </p>
  );
}

function inputClassForValue(value: string, note?: string): string {
  const needsAttention = Boolean(note) && !value.trim();
  return needsAttention
    ? `${INPUT_CLASS} border-amber-400 bg-amber-50/40`
    : INPUT_CLASS;
}

/** 紙の予定を撮影 / 画像選択し、ブラウザ内 OCR → 項目分類 → 予定登録フォームへ渡す */
export function PaperScanLegacyDialog({
  onClose,
  members,
  defaultYear,
  onRegister,
}: PaperScanLegacyDialogProps) {
  const [step, setStep] = useState<ScanStep>("select");
  const [image, setImage] = useState<SelectedImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<OcrProgress>({
    recognizing: false,
    percent: 0,
    firstRun: true,
  });
  const [result, setResult] = useState<OcrResult | null>(null);
  const [draft, setDraft] = useState<ScheduleOcrDraft | null>(null);
  const [showRawText, setShowRawText] = useState(false);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const libraryInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<OcrWorker | null>(null);
  /** 閉じた・画像を変えたあとに届いた古い読み取り結果を無視するための番号 */
  const runIdRef = useRef(0);

  const selectableMembers = members
    .filter((m) => m.is_active)
    .sort(compareMembers);

  // 画像を差し替えたとき・閉じたときに、前のプレビュー URL を解放する
  useEffect(() => {
    if (!image) {
      return;
    }
    return () => URL.revokeObjectURL(image.url);
  }, [image]);

  // 閉じたら OCR の worker も止める
  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      void workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // 同じ写真をもう一度選んでも change が起きるよう、毎回空に戻す
    event.target.value = "";
    if (!file) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      setError("画像ファイルを選んでください。");
      return;
    }
    setError(null);
    setResult(null);
    setDraft(null);
    setShowRawText(false);
    setImage({ file, url: URL.createObjectURL(file) });
    setStep("preview");
  };

  const chooseAgain = () => {
    runIdRef.current += 1;
    setImage(null);
    setResult(null);
    setDraft(null);
    setShowRawText(false);
    setError(null);
    setStep("select");
  };

  const getWorker = useCallback(async (): Promise<OcrWorker> => {
    if (workerRef.current) {
      return workerRef.current;
    }
    // SSR では読み込まず、押したときにだけブラウザで読み込む
    const { createWorker, PSM } = await import("tesseract.js");
    const worker = await createWorker(OCR_LANGUAGES, OCR_ENGINE_LSTM_ONLY, {
      logger: (message: LoggerMessage) => {
        setProgress((current) => ({
          ...current,
          recognizing: message.status === "recognizing text",
          percent: Math.round((message.progress ?? 0) * 100),
        }));
      },
      // 失敗は recognize の reject で扱う。未指定だと別途 Uncaught Error を投げられる
      errorHandler: () => {},
    });
    // 罫線入りの書式は自動のページ判定だと崩れやすいため、上から1列の文章として読む
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_COLUMN });
    workerRef.current = worker;
    return worker;
  }, []);

  const recognize = async () => {
    if (!image || step === "recognizing") {
      return;
    }
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    setStep("recognizing");
    setProgress({ recognizing: false, percent: 0, firstRun: workerRef.current === null });
    setResult(null);
    setDraft(null);
    setError(null);

    try {
      const worker = await getWorker();
      // 画像はブラウザ内の worker に渡すだけで、外部へは送らない
      const { data } = await worker.recognize(image.file);
      if (runId !== runIdRef.current) {
        return;
      }
      const text = data.text.trim();
      setResult({ text, confidence: Math.round(data.confidence) });
      setDraft(
        parseScheduleOcrText(text, {
          defaultYear,
          members,
        })
      );
      setStep("result");
    } catch (err) {
      if (runId !== runIdRef.current) {
        return;
      }
      console.error("[PaperScanDialog] OCR failed", err);
      // 失敗した worker は作り直す
      void workerRef.current?.terminate();
      workerRef.current = null;
      setError("画像を読み取れませんでした。もう一度お試しください。");
      setStep("error");
    }
  };

  const updateDraft = <K extends keyof ScheduleOcrDraft>(
    key: K,
    value: ScheduleOcrDraft[K]
  ) => {
    setDraft((current) => {
      if (!current) {
        return current;
      }
      const noteKey = key as keyof ScheduleOcrDraft["fieldNotes"];
      const clearNote = noteKey in (current.fieldNotes ?? {});
      return {
        ...current,
        [key]: value,
        fieldNotes: clearNote
          ? { ...current.fieldNotes, [noteKey]: undefined }
          : current.fieldNotes,
      };
    });
  };
  const toggleMember = (memberId: string) => {
    setDraft((current) => {
      if (!current) {
        return current;
      }
      const selected = current.member_ids.includes(memberId)
        ? current.member_ids.filter((id) => id !== memberId)
        : [...current.member_ids, memberId];
      return {
        ...current,
        member_ids: selected,
        fieldNotes: {
          ...current.fieldNotes,
          member_ids: selected.length === 0 ? "未選択" : undefined,
        },
      };
    });
  };

  const handleRegister = () => {
    if (!draft) {
      return;
    }
    onRegister({
      schedule_date: draft.schedule_date,
      customer_name: draft.customer_name,
      site_name: draft.site_name,
      equipment_name: draft.equipment_name,
      inspection_type: draft.inspection_type,
      member_ids: draft.member_ids,
      start_time: draft.start_time,
      end_time: draft.end_time,
      notes: draft.notes,
      dateYearAssumed: draft.dateYearAssumed,
      dateMissing: draft.dateMissing || !draft.schedule_date,
    });
  };
  const handleBackdropClick = () => {
    // 画像を選んだあとは、誤って背景に触れても閉じない
    if (!image) {
      onClose();
    }
  };

  const isRecognizing = step === "recognizing";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="paper-scan-title"
      onClick={handleBackdropClick}
    >
      <div
        className="flex max-h-[100dvh] w-full flex-col bg-white shadow-2xl sm:max-h-[94vh] sm:max-w-5xl sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 id="paper-scan-title" className="text-2xl font-bold sm:text-3xl">
            紙の予定を読み取る
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="min-h-14 rounded-xl border-2 border-slate-300 px-5 text-xl font-bold text-slate-700 hover:bg-slate-50"
          >
            ✕ 閉じる
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleFileChange}
            className="hidden"
          />
          <input
            ref={libraryInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
          />

          {step === "select" && (
            <div className="space-y-5">
              <p className="text-xl text-slate-700">
                点検予定の紙を撮影するか、保存してある写真を選んでください。
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="flex min-h-32 items-center justify-center gap-3 rounded-2xl bg-emerald-700 px-6 text-2xl font-bold text-white shadow hover:bg-emerald-800 active:bg-emerald-900"
                >
                  <CameraIcon />
                  カメラで撮影
                </button>
                <button
                  type="button"
                  onClick={() => libraryInputRef.current?.click()}
                  className="flex min-h-32 items-center justify-center gap-3 rounded-2xl border-2 border-emerald-700 bg-white px-6 text-2xl font-bold text-emerald-900 hover:bg-emerald-50 active:bg-emerald-100"
                >
                  <PhotoIcon />
                  写真を選択
                </button>
              </div>
              <p className="text-lg text-slate-500">
                紙全体が入るように、明るい場所でまっすぐ撮影してください。
                スマートフォン・iPad では背面カメラを使えます。
              </p>
            </div>
          )}

          {step !== "select" && image && (
            /* PC・iPad横向き(lg+)は左右、縦向き・スマホは上下 */
            <div className={step === "result" ? "grid gap-5 lg:grid-cols-2" : "space-y-4"}>
              <div>
                <p className="mb-2 text-lg font-bold text-slate-700">撮影した紙の画像</p>
                <div className="flex justify-center overflow-auto rounded-xl border-2 border-slate-200 bg-slate-100 p-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内の blob URL を表示するため next/image は使えない */}
                  <img
                    src={image.url}
                    alt="選んだ紙の写真"
                    className={`h-auto w-full object-contain ${step === "result" ? "max-h-[50dvh] lg:max-h-[70dvh]" : "max-h-[55dvh]"}`}
                    onError={() =>
                      setError("この画像は表示できませんでした。別の写真を選んでください。")
                    }
                  />
                </div>
                <p className="mt-2 break-all text-base text-slate-500">{image.file.name}</p>
              </div>

              {isRecognizing && (
                <div
                  className="rounded-xl border-2 border-emerald-200 bg-emerald-50 px-4 py-4"
                  role="status"
                  aria-live="polite"
                >
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="h-7 w-7 shrink-0 animate-spin rounded-full border-4 border-emerald-200 border-t-emerald-700"
                    />
                    <span className="text-xl font-bold text-emerald-950">
                      紙を読み取っています…
                      {progress.recognizing
                        ? `　読み取り中 ${progress.percent}%`
                        : "　準備中"}
                    </span>
                  </div>
                  <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-emerald-100">
                    <div
                      className="h-full rounded-full bg-emerald-700 transition-[width] duration-300"
                      style={{ width: `${progress.recognizing ? progress.percent : 5}%` }}
                    />
                  </div>
                  {!progress.recognizing && progress.firstRun && (
                    <p className="mt-2 text-base text-emerald-900">
                      初めて使うときは、読み取りに必要なデータの準備に少し時間がかかります。
                    </p>
                  )}
                </div>
              )}

              {step === "result" && draft && result && (
                <section aria-labelledby="ocr-result-title" className="space-y-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 id="ocr-result-title" className="text-2xl font-bold">
                      紙の読み取り結果
                    </h3>
                    <span className="text-base text-slate-500">
                      OCR自信度 {result.confidence}%（参考）
                    </span>
                  </div>
                  <p className="rounded-xl border-2 border-amber-200 bg-amber-50 px-3 py-2 text-base text-amber-950">
                    自動分類の結果です。紙画像と見比べて直してから「予定登録へ」を押してください。
                    この時点ではまだ保存されません。
                    <span className="mt-1 block font-bold">
                      黄色い枠の項目は読み取れなかったか要確認です。
                    </span>
                  </p>

                  <div>
                    <label htmlFor="ocr-date" className={LABEL_CLASS}>
                      日付（YYYY-MM-DD）
                    </label>
                    <input
                      id="ocr-date"
                      type="date"
                      value={draft.schedule_date}
                      onChange={(event) => {
                        const value = event.target.value;
                        setDraft((current) =>
                          current
                            ? {
                                ...current,
                                schedule_date: value,
                                dateMissing: !value,
                                dateYearAssumed: false,
                                fieldNotes: {
                                  ...current.fieldNotes,
                                  schedule_date: value
                                    ? undefined
                                    : "日付を選んでください",
                                },
                              }
                            : current
                        );
                      }}
                      className={`${inputClassForValue(draft.schedule_date, draft.fieldNotes.schedule_date)} sm:max-w-xs`}
                    />
                    <FieldNote note={draft.fieldNotes.schedule_date} />
                  </div>

                  <div>
                    <label htmlFor="ocr-customer" className={LABEL_CLASS}>
                      依頼者
                    </label>
                    <input
                      id="ocr-customer"
                      type="text"
                      value={draft.customer_name}
                      onChange={(event) => updateDraft("customer_name", event.target.value)}
                      className={inputClassForValue(
                        draft.customer_name,
                        draft.fieldNotes.customer_name
                      )}
                    />
                    <FieldNote note={draft.fieldNotes.customer_name} />
                  </div>

                  <div>
                    <label htmlFor="ocr-site" className={LABEL_CLASS}>
                      出頭先
                    </label>
                    <input
                      id="ocr-site"
                      type="text"
                      value={draft.site_name}
                      onChange={(event) => updateDraft("site_name", event.target.value)}
                      className={inputClassForValue(draft.site_name, draft.fieldNotes.site_name)}
                    />
                    <FieldNote note={draft.fieldNotes.site_name} />
                  </div>

                  <div>
                    <label htmlFor="ocr-equipment" className={LABEL_CLASS}>
                      作業内容・機器名・型番
                    </label>
                    <input
                      id="ocr-equipment"
                      type="text"
                      value={draft.equipment_name}
                      onChange={(event) => updateDraft("equipment_name", event.target.value)}
                      placeholder="作業内容や機器名・型番を入力"
                      className={inputClassForValue(
                        draft.equipment_name,
                        draft.fieldNotes.equipment_name
                      )}
                    />
                    <p className="mt-1 text-sm text-slate-500">
                      既存の「作業・機器」欄へ引き継ぎます
                    </p>
                    <FieldNote note={draft.fieldNotes.equipment_name} />
                  </div>

                  <div>
                    <label htmlFor="ocr-inspection" className={LABEL_CLASS}>
                      点検区分
                    </label>
                    <input
                      id="ocr-inspection"
                      type="text"
                      value={draft.inspection_type}
                      onChange={(event) => updateDraft("inspection_type", event.target.value)}
                      placeholder="例：3年点検"
                      className={inputClassForValue(
                        draft.inspection_type,
                        draft.fieldNotes.inspection_type
                      )}
                    />
                    <FieldNote note={draft.fieldNotes.inspection_type} />
                  </div>

                  <div>
                    <span className={LABEL_CLASS}>担当者</span>
                    {draft.memberAmbiguities.length > 0 && (
                      <p className="mb-2 rounded-lg bg-amber-100 px-3 py-2 text-base text-amber-900">
                        略記の候補が複数あります：
                        {draft.memberAmbiguities.map((item) => (
                          <span key={item.token} className="ml-2">
                            「{item.token}」→{" "}
                            {item.candidates.map((c) => c.name).join(" / ")}
                          </span>
                        ))}
                      </p>
                    )}
                    {selectableMembers.length === 0 ? (
                      <p className="text-base text-slate-600">社員マスタがありません。</p>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {selectableMembers.map((member) => {
                          const selected = draft.member_ids.includes(member.id);
                          return (
                            <button
                              key={member.id}
                              type="button"
                              onClick={() => toggleMember(member.id)}
                              aria-pressed={selected}
                              className={`min-h-14 rounded-xl border-2 px-2 text-xl font-bold ${
                                selected
                                  ? "border-emerald-800 bg-emerald-700 text-white"
                                  : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                              }`}
                            >
                              {selected ? "✓ " : ""}
                              {member.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <FieldNote note={draft.fieldNotes.member_ids} />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="ocr-start-time" className={LABEL_CLASS}>
                        開始時刻
                      </label>
                      <input
                        id="ocr-start-time"
                        type="time"
                        value={draft.start_time}
                        onChange={(event) => updateDraft("start_time", event.target.value)}
                        className={inputClassForValue(
                          draft.start_time,
                          draft.fieldNotes.start_time
                        )}
                      />
                      <FieldNote note={draft.fieldNotes.start_time} />
                    </div>
                    <div>
                      <label htmlFor="ocr-end-time" className={LABEL_CLASS}>
                        終了時刻
                      </label>
                      <input
                        id="ocr-end-time"
                        type="time"
                        value={draft.end_time}
                        onChange={(event) => updateDraft("end_time", event.target.value)}
                        className={inputClassForValue(draft.end_time, draft.fieldNotes.end_time)}
                      />
                      <FieldNote note={draft.fieldNotes.end_time} />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="ocr-notes" className={LABEL_CLASS}>
                      備考
                    </label>
                    <textarea
                      id="ocr-notes"
                      value={draft.notes}
                      onChange={(event) => updateDraft("notes", event.target.value)}
                      rows={3}
                      className={inputClassForValue(draft.notes, draft.fieldNotes.notes)}
                    />
                    <FieldNote note={draft.fieldNotes.notes} />
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setShowRawText((v) => !v)}
                      className="text-lg font-bold text-blue-800 underline"
                    >
                      {showRawText ? "読み取った全文を隠す" : "読み取った全文を表示"}
                    </button>
                    {showRawText && (
                      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-xl border-2 border-slate-300 bg-slate-50 p-3 font-sans text-base leading-relaxed text-slate-800">
                        {result.text || "（文字なし）"}
                      </pre>
                    )}
                  </div>
                </section>
              )}
            </div>
          )}

          {error && (
            <p className="mt-4 rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}
        </div>

        {step !== "select" && (
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
            {(step === "preview" || step === "recognizing") && (
              <>
                <button
                  type="button"
                  onClick={recognize}
                  disabled={isRecognizing}
                  className={PRIMARY_BUTTON_CLASS}
                >
                  {isRecognizing ? "読み取り中…" : "読み取り開始"}
                </button>
                <button
                  type="button"
                  onClick={chooseAgain}
                  disabled={isRecognizing}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  撮り直す / 選び直す
                </button>
              </>
            )}
            {(step === "result" || step === "error") && (
              <>
                {step === "result" && draft && (
                  <button type="button" onClick={handleRegister} className={PRIMARY_BUTTON_CLASS}>
                    予定登録へ
                  </button>
                )}
                <button type="button" onClick={recognize} className={SECONDARY_BUTTON_CLASS}>
                  もう一度読み取る
                </button>
                <button type="button" onClick={chooseAgain} className={SECONDARY_BUTTON_CLASS}>
                  別の画像を選ぶ
                </button>
                <button type="button" onClick={onClose} className={SECONDARY_BUTTON_CLASS}>
                  閉じる
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
