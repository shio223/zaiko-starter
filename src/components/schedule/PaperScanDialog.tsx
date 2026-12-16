"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { CameraCapture, canUseInAppCamera } from "@/components/schedule/CameraCapture";
import { PaperScanDebugPanel, type PhotoDebugInfo } from "@/components/schedule/PaperScanDebugPanel";
import { PaperScanLegacyDialog } from "@/components/schedule/PaperScanLegacyDialog";
import { SlipLayoutEditor } from "@/components/schedule/SlipLayoutEditor";
import { SlipRegionEditor } from "@/components/schedule/SlipRegionEditor";
import type { ScheduleOcrFormDraft } from "@/components/schedule/ScheduleFormDialog";
import { buildDictionary, EMPTY_DICTIONARY, type ScanDictionary } from "@/lib/ocr/candidates";
import {
  decodeImageFileWithInfo,
  fileToJpegBlob,
  rgbaToDataUrl,
  rgbaToJpegBlob,
} from "@/lib/ocr/browser-image";
import { downscaleRgba, type Quad, type Rgba } from "@/lib/ocr/image-ops";
import { loadRecognizers, type Recognizers } from "@/lib/ocr/ppocr-browser";
import {
  scanPhoto,
  scanRegion,
  scanWithLines,
  type ScanOptions,
  type ScannedSlip,
} from "@/lib/ocr/scan-engine";
import { defaultQuad } from "@/lib/ocr/slip-detect";
import { defaultLines } from "@/lib/ocr/slip-layout";
import { isValidRedText, normalizeRedText, redNoteCandidates } from "@/lib/ocr/red-note";
import { LOW_CONFIDENCE, type TextField } from "@/lib/ocr/slip-parse";
import { normalizeKey } from "@/lib/ocr/text-normalize";
import { savePaperScan } from "@/lib/supabase/paper-scans";
import { scheduleDictionarySource } from "@/lib/supabase/schedule-dictionary";
import { scanCorrectionSource } from "@/lib/supabase/scan-corrections";
import {
  fetchSchedulesInRange,
  saveSchedule,
  saveScannedSchedule,
  type ScheduleSaveError,
} from "@/lib/supabase/schedules";
import { fetchBusinessDayOverrides } from "@/lib/supabase/business-days";
import {
  holidayDatesBetween,
  weekdayLabelJa,
  workDatesBetween,
  type BusinessDayOverridesMap,
} from "@/lib/schedule/business-days";
import { INSPECTION_TYPE_PRESETS } from "@/lib/types/schedule";
import type { ScheduleMember } from "@/lib/types/schedule";
import { isValidDateKey, todayDateKey } from "@/lib/utils/schedule-date";
import { getSelectableFieldMembers } from "@/lib/utils/schedule";
import { CASE_OWNERS, normalizeCaseOwner } from "@/lib/schedule/case-owner";
import {
  legacyDualFromUnits,
  MAX_EQUIPMENT_UNITS,
  normalizeEquipmentUnits,
} from "@/lib/schedule/equipment-units";

type ExtraEquipmentUnit = {
  equipment: string;
  inspection: string;
  separateMembers: boolean;
  memberIds: string[];
};

type PaperScanDialogProps = {
  onClose: () => void;
  /** 担当者の選択用（有効な社員マスタ） */
  members: ScheduleMember[];
  /** 従来方式（簡易）で使う、年なし日付の補完に使う年 */
  defaultYear: number;
  /** 「詳細フォームで開く」で、確認済みの下書きを予定登録フォームへ渡す */
  onRegister: (draft: ScheduleOcrFormDraft) => void;
  /** 予定を登録したあとに呼ぶ（画面の予定一覧を読み直す） */
  onSaved?: () => void;
  /** 読み取った用紙をすべて登録し終えて画面を閉じるときに呼ぶ（登録した件数） */
  onCompleted?: (registered: number) => void;
};

type CardForm = {
  date: string;
  customer: string;
  site: string;
  equipment: string;
  inspection: string;
  notes: string;
  /** 赤文字メモ（「3日目/3日」など）。備考とは別に保存する */
  redNote: string;
  memberIds: string[];
  /** 案件担当者。OCR では自動確定しない（空＝指定なし） */
  caseOwner: string;
  /** 複数日予定（OCR では自動オンにしない） */
  multiDay: boolean;
  startDate: string;
  endDate: string;
  includeHolidayDates: string[];
  /**
   * 2台目以降（OCR では自動追加しない）。
   * 1台目は equipment / inspection。空配列＝1台のみ。
   */
  extraUnits: ExtraEquipmentUnit[];
};

type CardStatus = "editing" | "saving" | "registered";

/** 開発環境だけ、文字認識に渡した画像を確認できるようにする */
const SHOW_OCR_DEBUG = process.env.NODE_ENV === "development";

type SlipCard = {
  key: string;
  batchId: string;
  photoName: string;
  scan: ScannedSlip;
  /** 補正後の用紙の画像（表示用） */
  slipUrl: string;
  /** 項目ごとの該当部分の画像（表示用） */
  cellUrls: { date: string; requester: string; site: string; work: string };
  /** 読み取り直後の値（修正されたかの判定用） */
  initial: CardForm;
  form: CardForm;
  /** 開発用の確認パネルに出す写真の情報 */
  photoDebug: PhotoDebugInfo | null;
  status: CardStatus;
  error: string | null;
  notice: string | null;
  /** 用紙ごとの ID。同じ用紙の再送・連打で予定が2件にならないよう、登録のたびに同じ値を送る */
  scanKey: string;
  /** 登録した予定の id（登録済みのときだけ） */
  scheduleId: string | null;
  /** 画像・読み取り履歴の保存（予定の登録とは別に管理する） */
  history: "none" | "saving" | "saved" | "failed";
  /** 同じ日に同じ出頭先などの予定が既にあるときの確認（「別の予定として登録」で続行） */
  duplicateNote: string | null;
  /** 開いている調整画面（読み取り範囲／項目の罫線） */
  editor: "region" | "layout" | null;
  /** 調整後の読み取り直しを実行中 */
  rereading: boolean;
  /** 自動検出した最初の位置（調整画面の「戻す」用） */
  autoQuad: Quad;
  autoLines: ScannedSlip["lines"];
};

/** 用紙の位置を自動では確定できなかった写真（読み取りは実行していない。手動で範囲を指定してもらう） */
type FailedPhoto = {
  key: string;
  batchId: string;
  photoName: string;
  problems: string[];
  suggestedQuad: Quad;
  reading: boolean;
  error: string | null;
  photoDebug: PhotoDebugInfo | null;
};

/** 読み取りに使う写真（batchId ごと）。調整画面で撮影した元の写真を表示するために保持する */
type PhotoEntry = { image: Rgba; url: string; wholeQuad: Quad };

type Phase =
  | { kind: "select" }
  | { kind: "busy"; message: string; ratio?: number }
  | { kind: "result" }
  | { kind: "fatal"; message: string };

const SECONDARY_BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";
const PRIMARY_BUTTON_CLASS =
  "min-h-14 rounded-xl bg-emerald-700 px-6 text-xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60";
const INPUT_CLASS =
  "w-full max-w-full rounded-xl border-2 bg-white px-4 py-3 text-xl focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200";
const LABEL_CLASS = "mb-1 block text-lg font-bold text-slate-800";

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

type Flag = "blank" | "low" | "unsure" | null;

/**
 * 読み取り結果のうち、文字欄の「要確認」の状態。
 * 空欄は、用紙の枠の位置が確認できている（verified）ときだけ「記載なし」と言い切る。
 * 確認できていないときは、別の場所を切り出した結果かもしれないので「確認できない」とする。
 */
function fieldFlag(field: TextField, current: string, initial: string, verified: boolean): Flag {
  if (current !== initial) {
    return null; // 人が直した項目は確認済み
  }
  if (field.blank) {
    return verified ? "blank" : "unsure";
  }
  return field.confidence < LOW_CONFIDENCE ? "low" : null;
}

function borderClass(flag: Flag, missingRequired = false): string {
  if (flag === "low" || flag === "unsure" || missingRequired) {
    return "border-amber-400 bg-amber-50/50";
  }
  if (flag === "blank") {
    return "border-slate-300 bg-slate-50";
  }
  return "border-slate-300";
}

function FlagNote({ flag, blankText }: { flag: Flag; blankText: string }) {
  if (flag === "unsure") {
    return (
      <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-base font-bold text-amber-900">
        この欄に記入があるか確認できませんでした（枠の位置を確認できていません）。画像と見比べてください。
      </p>
    );
  }
  if (flag === "low") {
    return (
      <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-base font-bold text-amber-900">
        読み取りに自信がありません。画像と見比べて確認してください。
      </p>
    );
  }
  if (flag === "blank") {
    return <p className="mt-1 text-base text-slate-500">{blankText}</p>;
  }
  return null;
}

function CellThumb({ src, label }: { src: string; label: string }) {
  return (
    <div className="mb-1.5 overflow-hidden rounded-lg border border-slate-300 bg-white p-1">
      {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内で作った画像（data URL）を表示するため next/image は使えない */}
      <img src={src} alt={`${label}の用紙の画像`} className="h-14 w-auto max-w-full object-contain object-left" />
    </div>
  );
}

function CandidateChips({
  values,
  current,
  onPick,
  label,
}: {
  values: string[];
  current: string;
  onPick: (value: string) => void;
  label: string;
}) {
  const shown = values.filter((v) => v !== current);
  if (shown.length === 0) {
    return null;
  }
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      <span className="text-base font-bold text-slate-600">{label}</span>
      {shown.map((value) => (
        <button
          key={value}
          type="button"
          onClick={() => onPick(value)}
          className="min-h-11 rounded-full border-2 border-blue-300 bg-blue-50 px-4 text-lg font-bold text-blue-900 hover:bg-blue-100 active:bg-blue-200"
        >
          {value}
        </button>
      ))}
    </div>
  );
}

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

/** 作業欄に何か書かれているか（型番が空でも、作業内容や点検周期が読めたか） */
function hasWorkContent(scan: ScannedSlip): boolean {
  const w = scan.work;
  return Boolean(
    w.inspection.value || w.inspection.rawText || w.cycle || w.supplement.length > 0 || w.unmatched.length > 0
  );
}

function buildCard(
  scan: ScannedSlip,
  key: string,
  batchId: string,
  photoName: string,
  photoDebug: PhotoDebugInfo | null,
  previous?: SlipCard
): SlipCard {
  const form = formFromScan(scan);
  return {
    key,
    batchId,
    photoName,
    scan,
    slipUrl: rgbaToDataUrl(scan.image, undefined, 0.8),
    cellUrls: {
      date: rgbaToDataUrl(scan.image, scan.cells.date, 0.8),
      requester: rgbaToDataUrl(scan.image, scan.cells.requester, 0.8),
      site: rgbaToDataUrl(scan.image, scan.cells.site, 0.8),
      work: rgbaToDataUrl(scan.image, scan.cells.work, 0.8),
    },
    initial: form,
    // 読み取り直しても、利用者が選んだ担当・複数日・2台目は引き継ぐ（OCRで自動上書きしない）
    form: {
      ...form,
      memberIds: previous?.form.memberIds ?? [],
      caseOwner: previous?.form.caseOwner ?? "",
      multiDay: previous?.form.multiDay ?? false,
      startDate: previous?.form.multiDay ? previous.form.startDate : form.startDate,
      endDate: previous?.form.multiDay ? previous.form.endDate : form.endDate,
      includeHolidayDates: previous?.form.includeHolidayDates ?? [],
      extraUnits: previous?.form.extraUnits ?? [],
    },
    photoDebug,
    status: "editing",
    error: null,
    notice: null,
    scanKey: previous?.scanKey ?? newId(),
    scheduleId: null,
    history: "none",
    duplicateNote: null,
    editor: null,
    rereading: false,
    autoQuad: previous?.autoQuad ?? scan.quad,
    autoLines: previous?.autoLines ?? scan.lines,
  };
}

function formFromScan(scan: ScannedSlip): CardForm {
  const date = scan.date.value;
  return {
    date,
    customer: scan.requester.value,
    site: scan.site.value,
    equipment: scan.work.model.value,
    inspection: scan.work.inspection.value,
    notes: scan.notes,
    redNote: scan.red ? normalizeRedText(scan.red.text) : "",
    memberIds: [],
    // OCR 結果から案件担当者は確定しない
    caseOwner: "",
    // 複数日・追加機器は利用者が明示したときだけ（OCR では自動確定しない）
    multiDay: false,
    startDate: date || "",
    endDate: date || "",
    includeHolidayDates: [],
    extraUnits: [],
  };
}

/** 保存する「読み取り直後の結果」（修正前） */
function recognizedSnapshot(scan: ScannedSlip): Record<string, unknown> {
  return {
    date: {
      value: scan.date.value,
      raw: scan.date.raw,
      yearAssumed: scan.date.yearAssumed,
      confidence: Number(scan.date.confidence.toFixed(3)),
    },
    requester: { value: scan.requester.value, confidence: Number(scan.requester.confidence.toFixed(3)) },
    site: { value: scan.site.value, confidence: Number(scan.site.confidence.toFixed(3)) },
    model: {
      value: scan.work.model.value,
      raw: scan.work.model.rawText,
      confidence: Number(scan.work.model.confidence.toFixed(3)),
      uncertain: Boolean(scan.work.model.uncertain),
      candidates: scan.work.model.candidates.map((c) => c.value),
    },
    inspection: { value: scan.work.inspection.value, raw: scan.work.inspection.rawText },
    cycle: scan.work.cycle,
    supplement: scan.work.supplement,
    red: scan.red ? { text: scan.red.text, confidence: Number(scan.red.confidence.toFixed(3)) } : null,
    notes: scan.notes,
    fromLines: scan.fromLines,
    layoutVerified: scan.layoutVerified,
    manual: scan.manual,
    elapsedMs: scan.elapsedMs,
  };
}

/**
 * 紙の予定を撮影 / 画像選択し、ブラウザ内で（PP-OCRv5・NDLOCR-Lite で）用紙ごとに読み取る。
 * 結果は一覧で確認・修正してから、1枚ずつ予定として登録する（自動では確定しない）。
 * 登録時に、元の写真・用紙の画像と読み取り履歴も保存する（021 適用後）。
 */
export function PaperScanDialog({
  onClose,
  members,
  defaultYear,
  onRegister,
  onSaved,
  onCompleted,
}: PaperScanDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "select" });
  const [cards, setCards] = useState<SlipCard[]>([]);
  const [failed, setFailed] = useState<FailedPhoto[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [useLegacy, setUseLegacy] = useState(false);
  const [dictionary, setDictionary] = useState<ScanDictionary>(EMPTY_DICTIONARY);
  const [overrides, setOverrides] = useState<BusinessDayOverridesMap>({});
  const [totalMs, setTotalMs] = useState(0);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  /** ガイド枠つきの撮影画面（使えない端末では端末標準のカメラを開く） */
  const [cameraOpen, setCameraOpen] = useState(false);
  const openCamera = () => {
    if (canUseInAppCamera()) {
      setCameraOpen(true);
    } else {
      cameraInputRef.current?.click();
    }
  };
  const libraryInputRef = useRef<HTMLInputElement | null>(null);
  const dictionaryRef = useRef<Promise<ScanDictionary> | null>(null);
  /** 保存時に使う、元の写真ファイル（batchId ごと）と、補正後の用紙画像（card key ごと） */
  const originalFiles = useRef(new Map<string, File>());
  const slipImages = useRef(new Map<string, Rgba>());
  const photos = useRef(new Map<string, PhotoEntry>());

  const selectableMembers = useMemo(
    // お客様先の現場作業担当者のみ（事務所勤務4名・ハンコ候補は自動登録しない）
    () => getSelectableFieldMembers(members),
    [members]
  );
  useEffect(() => {
    let active = true;
    const today = todayDateKey();
    const from = today.slice(0, 4) + "-01-01";
    const to = String(Number(today.slice(0, 4)) + 1) + "-12-31";
    fetchBusinessDayOverrides(from, to)
      .then((result) => {
        if (active) setOverrides(result.overrides);
      })
      .catch(() => {
        if (active) setOverrides({});
      });
    return () => {
      active = false;
    };
  }, []);
  const inspectionChoices = useMemo(() => dictionary.inspections.slice(0, 8), [dictionary]);

  // Esc で閉じられるようにする
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 読み取り結果があるときは、誤って Esc で消さない
      if (event.key === "Escape" && phase.kind !== "busy" && cards.length === 0 && failed.length === 0) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase.kind, cards.length, failed.length]);

  const getDictionary = useCallback((): Promise<ScanDictionary> => {
    if (!dictionaryRef.current) {
      dictionaryRef.current = buildDictionary([scheduleDictionarySource, scanCorrectionSource]).then((d) => {
        setDictionary(d);
        return d;
      });
    }
    return dictionaryRef.current;
  }, []);

  const handleFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) {
        return;
      }
      setNotice(null);
      setPhase({ kind: "busy", message: "文字認識エンジンを準備しています…" });
      let engines: Recognizers;
      try {
        engines = await loadRecognizers((status) =>
          setPhase({ kind: "busy", message: status.message, ratio: status.progress })
        );
      } catch (error) {
        console.error("[PaperScanDialog] engine load failed", error);
        setPhase({
          kind: "fatal",
          message:
            "文字認識エンジンを読み込めませんでした。通信状況を確認して、もう一度お試しください。" +
            "（ブラウザが WebAssembly に対応していない場合は、従来方式で読み取れます）",
        });
        return;
      }
      const dict = await getDictionary().catch(() => EMPTY_DICTIONARY);
      const todayKey = todayDateKey();
      const added: SlipCard[] = [];
      const addedFailed: FailedPhoto[] = [];
      let elapsed = 0;
      try {
        for (let f = 0; f < files.length; f += 1) {
          const file = files[f];
          const prefix = files.length > 1 ? `写真 ${f + 1}/${files.length}：` : "";
          setPhase({ kind: "busy", message: `${prefix}写真を解析しています…` });
          const started = performance.now();
          const decoded = await decodeImageFileWithInfo(file);
          const photo = decoded.image;
          const batchId = newId();
          originalFiles.current.set(batchId, file);
          photos.current.set(batchId, {
            image: photo,
            url: rgbaToDataUrl(downscaleRgba(photo, 1600).img, undefined, 0.8),
            wholeQuad: [
              { x: 0, y: 0 },
              { x: photo.width, y: 0 },
              { x: photo.width, y: photo.height },
              { x: 0, y: photo.height },
            ],
          });
          const result = await scanPhoto(photo, {
            recognizer: engines.recognizer,
            textRecognizer: engines.textRecognizer,
            debug: SHOW_OCR_DEBUG,
            dictionary: dict,
            todayKey,
            onProgress: (p) => {
              if (p.phase === "slip") {
                setPhase({
                  kind: "busy",
                  message: `${prefix}用紙 ${(p.slipIndex ?? 0) + 1}/${p.slipTotal ?? 1} を読み取っています…`,
                });
              }
            },
          });
          elapsed += performance.now() - started;
          const photoDebug: PhotoDebugInfo | null = SHOW_OCR_DEBUG
            ? {
                sourceWidth: decoded.sourceWidth,
                sourceHeight: decoded.sourceHeight,
                decodedWidth: photo.width,
                decodedHeight: photo.height,
                fileType: file.type,
                fileSize: file.size,
                detectionMethod: result.detectionMethod,
                rejected: result.rejected.map((r) => ({
                  source: r.source,
                  areaRatio: r.areaRatio,
                  problems: r.problems,
                })),
              }
            : null;
          if (result.needsManual) {
            // 用紙の位置を確認できなかった：誤った場所を読まないよう、読み取りは行わず手動の指定へ
            addedFailed.push({
              key: `${batchId}-manual`,
              batchId,
              photoName: file.name,
              problems: Array.from(new Set(result.rejected.flatMap((r) => r.problems))),
              suggestedQuad: result.suggestedQuad,
              reading: false,
              error: null,
              photoDebug,
            });
          }
          for (const scan of result.slips) {
            const key = `${batchId}-${scan.index}`;
            slipImages.current.set(key, scan.image);
            added.push(buildCard(scan, key, batchId, file.name, photoDebug));
          }
        }
      } catch (error) {
        console.error("[PaperScanDialog] scan failed", error);
        if (added.length === 0 && addedFailed.length === 0) {
          setPhase({
            kind: "fatal",
            message:
              error instanceof Error
                ? `読み取りに失敗しました：${error.message}`
                : "読み取りに失敗しました。別の写真でお試しください。",
          });
          return;
        }
        setNotice("一部の写真は読み取れませんでした。読み取れた用紙だけ表示しています。");
      }
      setCards((current) => [...current, ...added]);
      setFailed((current) => [...current, ...addedFailed]);
      setTotalMs((ms) => ms + elapsed);
      setPhase({ kind: "result" });
    },
    [getDictionary]
  );

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void handleFiles(files);
  };

  /** 手動調整後の読み取りに使う設定（文字認識エンジンは読み込み済みのものを使う） */
  const buildScanOptions = useCallback(async (): Promise<ScanOptions> => {
    const engines = await loadRecognizers();
    const dict = await getDictionary().catch(() => EMPTY_DICTIONARY);
    return {
      recognizer: engines.recognizer,
      textRecognizer: engines.textRecognizer,
      dictionary: dict,
      todayKey: todayDateKey(),
      debug: SHOW_OCR_DEBUG,
    };
  }, [getDictionary]);

  const patchCard = useCallback((key: string, patch: Partial<SlipCard>) => {
    setCards((current) => current.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  }, []);

  /** 四隅を直した範囲で、元の写真から読み取り直す */
  const rereadRegion = async (card: SlipCard, quad: Quad) => {
    const entry = photos.current.get(card.batchId);
    if (!entry) {
      patchCard(card.key, { error: "元の写真が残っていないため、読み取り直せません。写真を撮り直してください。" });
      return;
    }
    patchCard(card.key, { rereading: true, error: null });
    try {
      const scan = await scanRegion(entry.image, quad, await buildScanOptions(), card.scan.index);
      slipImages.current.set(card.key, scan.image);
      setCards((current) =>
        current.map((c) =>
          c.key === card.key ? buildCard(scan, c.key, c.batchId, c.photoName, c.photoDebug, c) : c
        )
      );
    } catch (error) {
      console.error("[PaperScanDialog] reread failed", error);
      patchCard(card.key, { rereading: false, error: "読み取り直しに失敗しました。範囲を変えてもう一度お試しください。" });
    }
  };

  /** 罫線を直した位置で、補正済みの用紙画像から読み取り直す */
  const rereadLayout = async (card: SlipCard, lines: ScannedSlip["lines"]) => {
    patchCard(card.key, { rereading: true, error: null });
    try {
      const scan = await scanWithLines(card.scan.image, card.scan.quad, lines, await buildScanOptions(), card.scan.index);
      slipImages.current.set(card.key, scan.image);
      setCards((current) =>
        current.map((c) =>
          c.key === card.key ? buildCard(scan, c.key, c.batchId, c.photoName, c.photoDebug, c) : c
        )
      );
    } catch (error) {
      console.error("[PaperScanDialog] reread (lines) failed", error);
      patchCard(card.key, { rereading: false, error: "読み取り直しに失敗しました。罫線の位置を変えてもう一度お試しください。" });
    }
  };

  /** 自動では位置を確定できなかった写真を、利用者が指定した四隅で読み取る */
  const readFailedPhoto = async (item: FailedPhoto, quad: Quad) => {
    const entry = photos.current.get(item.batchId);
    if (!entry) {
      setFailed((current) =>
        current.map((f) => (f.key === item.key ? { ...f, error: "元の写真が残っていません。撮り直してください。" } : f))
      );
      return;
    }
    setFailed((current) => current.map((f) => (f.key === item.key ? { ...f, reading: true, error: null } : f)));
    try {
      const index = cards.filter((c) => c.batchId === item.batchId).length;
      const scan = await scanRegion(entry.image, quad, await buildScanOptions(), index);
      const key = `${item.batchId}-m${newId().slice(0, 8)}`;
      slipImages.current.set(key, scan.image);
      setCards((current) => [...current, buildCard(scan, key, item.batchId, item.photoName, item.photoDebug)]);
      setFailed((current) => current.filter((f) => f.key !== item.key));
    } catch (error) {
      console.error("[PaperScanDialog] manual read failed", error);
      setFailed((current) =>
        current.map((f) =>
          f.key === item.key
            ? { ...f, reading: false, error: "読み取りに失敗しました。範囲を変えてもう一度お試しください。" }
            : f
        )
      );
    }
  };

  /** 同じ写真に、見つけられなかった用紙がもう1枚あるときの範囲指定 */
  const addManualRegion = (card: SlipCard) => {
    const entry = photos.current.get(card.batchId);
    if (!entry) {
      return;
    }
    setFailed((current) => [
      ...current,
      {
        key: `${card.batchId}-manual-${newId().slice(0, 8)}`,
        batchId: card.batchId,
        photoName: card.photoName,
        problems: [],
        suggestedQuad: defaultQuad(entry.image),
        reading: false,
        error: null,
        photoDebug: card.photoDebug,
      },
    ]);
  };

  const removeFailed = (key: string) => {
    setFailed((current) => current.filter((f) => f.key !== key));
  };

  const updateForm = useCallback((key: string, patch: Partial<CardForm>) => {
    setCards((current) =>
      current.map((c) => (c.key === key ? { ...c, form: { ...c.form, ...patch }, error: null } : c))
    );
  }, []);

  const toggleMember = (key: string, memberId: string) => {
    setCards((current) =>
      current.map((c) => {
        if (c.key !== key) {
          return c;
        }
        const has = c.form.memberIds.includes(memberId);
        return {
          ...c,
          error: null,
          form: {
            ...c.form,
            memberIds: has
              ? c.form.memberIds.filter((id) => id !== memberId)
              : [...c.form.memberIds, memberId],
          },
        };
      })
    );
  };

  const addExtraUnit = (key: string) => {
    setCards((current) =>
      current.map((c) => {
        if (c.key !== key) return c;
        if (c.form.extraUnits.length + 1 >= MAX_EQUIPMENT_UNITS) return c;
        return {
          ...c,
          error: null,
          form: {
            ...c.form,
            extraUnits: [
              ...c.form.extraUnits,
              { equipment: "", inspection: "", separateMembers: false, memberIds: [] },
            ],
          },
        };
      })
    );
  };

  const removeExtraUnit = (key: string, index: number) => {
    setCards((current) =>
      current.map((c) => {
        if (c.key !== key) return c;
        return {
          ...c,
          error: null,
          form: {
            ...c.form,
            extraUnits: c.form.extraUnits.filter((_, i) => i !== index),
          },
        };
      })
    );
  };

  const patchExtraUnit = (key: string, index: number, patch: Partial<ExtraEquipmentUnit>) => {
    setCards((current) =>
      current.map((c) => {
        if (c.key !== key) return c;
        return {
          ...c,
          error: null,
          form: {
            ...c.form,
            extraUnits: c.form.extraUnits.map((unit, i) =>
              i === index ? { ...unit, ...patch } : unit
            ),
          },
        };
      })
    );
  };

  const toggleExtraUnitMember = (key: string, index: number, memberId: string) => {
    setCards((current) =>
      current.map((c) => {
        if (c.key !== key) return c;
        return {
          ...c,
          error: null,
          form: {
            ...c.form,
            extraUnits: c.form.extraUnits.map((unit, i) => {
              if (i !== index) return unit;
              const has = unit.memberIds.includes(memberId);
              return {
                ...unit,
                memberIds: has
                  ? unit.memberIds.filter((id) => id !== memberId)
                  : [...unit.memberIds, memberId],
              };
            }),
          },
        };
      })
    );
  };

  const toggleIncludeHoliday = (key: string, day: string) => {
    setCards((current) =>
      current.map((c) => {
        if (c.key !== key) return c;
        const has = c.form.includeHolidayDates.includes(day);
        return {
          ...c,
          error: null,
          form: {
            ...c.form,
            includeHolidayDates: has
              ? c.form.includeHolidayDates.filter((d) => d !== day)
              : [...c.form.includeHolidayDates, day],
          },
        };
      })
    );
  };

  const removeCard = (key: string) => {
    setCards((current) => current.filter((c) => c.key !== key));
    slipImages.current.delete(key);
  };

  const validateCard = (card: SlipCard): string | null => {
    const form = card.form;
    if (form.multiDay) {
      if (!isValidDateKey(form.startDate) || !isValidDateKey(form.endDate)) {
        return "開始日と終了日を選んでください。";
      }
      if (form.endDate < form.startDate) {
        return "終了日は開始日以降にしてください。";
      }
      const work = workDatesBetween(form.startDate, form.endDate, overrides, form.includeHolidayDates) ?? [];
      if (work.length === 0) {
        return "期間内に登録できる営業日がありません。休日を含めるか期間を変えてください。";
      }
    } else if (!isValidDateKey(form.date)) {
      return "日付を選んでください。";
    }
    if (!form.site.trim() && !form.customer.trim()) {
      return "出頭先または依頼者を入力してください。";
    }
    for (let i = 0; i < form.extraUnits.length; i += 1) {
      if (!form.extraUnits[i].equipment.trim()) {
        return `${i + 2}台目の機器名を入力するか、その機器を削除してください。`;
      }
    }
    return null;
  };

  /** 登録処理中の用紙（state の更新前の連打も止める） */
  const registering = useRef(new Set<string>());

  /** 同じ日・同じ出頭先（依頼者）・同じ型番の予定が既にあれば、その説明（別の正当な予定もあり得るので確認だけ） */
  const findSimilarSchedule = async (form: CardForm): Promise<string | null> => {
    const day = form.multiDay ? form.startDate : form.date;
    if (!isValidDateKey(day)) return null;
    const sameDay = await fetchSchedulesInRange(day, day);
    const place = normalizeKey(form.site || form.customer);
    const model = normalizeKey(form.equipment);
    const hit = sameDay.find(
      (s) =>
        s.entry_type === "visit" &&
        normalizeKey(s.site_name || s.customer_name) === place &&
        normalizeKey(s.equipment_name) === model
    );
    if (!hit) {
      return null;
    }
    const what = [hit.site_name || hit.customer_name, hit.equipment_name].filter(Boolean).join("・");
    return `${form.date.slice(5).replace("-", "/")} に同じ内容の予定（${what}）が既に登録されています。`;
  };

  const registerCard = async (key: string, confirmedDuplicate = false) => {
    const card = cards.find((c) => c.key === key);
    // status=registered は呼び出し側で除外。scheduleId があっても途中失敗の再試行は許可する
    if (!card || card.status !== "editing" || registering.current.has(key)) {
      return; // 登録中・登録済みの用紙は登録しない
    }
    const problem = validateCard(card);
    if (problem) {
      patchCard(key, { error: problem });
      return;
    }
    registering.current.add(key);
    patchCard(key, { status: "saving", error: null, notice: null });
    const form = card.form;
    let scheduleId: string;
    let created = true;
    try {
      if (!confirmedDuplicate) {
        const similar = await findSimilarSchedule(form).catch(() => null);
        if (similar) {
          patchCard(key, { status: "editing", duplicateNote: similar });
          return;
        }
      }
      const scheduleDate = form.multiDay ? form.startDate : form.date;
      const blankSeriesAssignees = form.multiDay;
      const unitsPayload = normalizeEquipmentUnits([
        {
          equipment_name: form.equipment.trim(),
          inspection_type: form.inspection.trim(),
          member_ids: [],
        },
        ...form.extraUnits.map((unit) => ({
          equipment_name: unit.equipment.trim(),
          inspection_type: unit.inspection.trim(),
          member_ids: blankSeriesAssignees || !unit.separateMembers ? [] : unit.memberIds,
        })),
      ]);
      const legacy = legacyDualFromUnits(unitsPayload);
      const input = {
        schedule_date: scheduleDate,
        entry_type: "visit" as const,
        customer_name: form.customer.trim(),
        site_name: form.site.trim(),
        equipment_name: legacy.equipment_name,
        inspection_type: legacy.inspection_type,
        start_time: null,
        end_time: null,
        notes: form.notes.trim(),
        red_note: normalizeRedText(form.redNote),
        member_ids: blankSeriesAssignees ? [] : form.memberIds,
        case_owner: normalizeCaseOwner(form.caseOwner),
        series_start: form.multiDay ? form.startDate : scheduleDate,
        series_end: form.multiDay ? form.endDate : scheduleDate,
        include_holiday_dates: form.multiDay ? form.includeHolidayDates : [],
        is_tentative: false,
        equipment_name_2: legacy.equipment_name_2,
        inspection_type_2: legacy.inspection_type_2,
        equipment2_member_ids: legacy.equipment2_member_ids,
        equipment_units: unitsPayload,
      };
      const needsSeriesOrMulti = form.multiDay || form.extraUnits.length > 0;
      if (needsSeriesOrMulti) {
        // 複数日・複数機器は通常の予定保存（series / equipment units）と共通
        // 途中失敗後の再試行は card.scheduleId でシリーズを更新し重複を防ぐ
        scheduleId = await saveSchedule(input, card.scheduleId ?? undefined);
        created = !card.scheduleId;
      } else {
        const result = await saveScannedSchedule(card.scanKey, input);
        scheduleId = result.id;
        created = result.created;
      }
    } catch (error) {
      const saveErr = error as ScheduleSaveError;
      const message = error instanceof Error ? error.message : "";
      const guarded = (error as { serverGuarded?: boolean } | null)?.serverGuarded !== false;
      patchCard(key, {
        status: "editing",
        // 複数日途中失敗で残ったシリーズ id を保持し、再試行で重複登録しない
        scheduleId: saveErr.partialId ?? card.scheduleId,
        error: !/fetch|network|timeout/i.test(message)
          ? `予定を登録できませんでした：${message || "不明なエラー"}`
          : guarded
            ? "通信が途切れたため、登録できたか確認できませんでした。もう一度「この予定を登録」を押してください（同じ用紙の予定が2件になることはありません）。"
            : "通信が途切れたため、登録できたか確認できませんでした。もう一度押すと、同じ日に同じ予定があるかを確かめてから登録します。",
      });
      return;
    } finally {
      registering.current.delete(key);
    }

    // 予定の登録はここで確定（画像・履歴の保存に失敗しても、登録済みのまま再登録させない）
    patchCard(key, {
      status: "registered",
      scheduleId,
      duplicateNote: null,
      notice: created ? "予定を登録しました。" : "この用紙の予定は既に登録されていました（二重には登録していません）。",
      history: created ? "saving" : "none",
    });
    onSaved?.();
    if (!created) {
      return;
    }

    const file = originalFiles.current.get(card.batchId);
    const slipImage = slipImages.current.get(key);
    const [original, slip] = await Promise.all([
      file ? fileToJpegBlob(file, 2000).catch(() => null) : Promise.resolve(null),
      slipImage ? rgbaToJpegBlob(slipImage, 1600).catch(() => null) : Promise.resolve(null),
    ]);
    const saved = await savePaperScan({
      batchId: card.batchId,
      slipIndex: card.scan.index,
      original,
      slip,
      recognized: recognizedSnapshot(card.scan),
      confirmed: { ...form },
      scheduleId,
    });
    patchCard(key, {
      history: saved.ok ? "saved" : "failed",
      notice: saved.ok
        ? saved.warning
          ? `予定を登録しました。${saved.warning}`
          : "予定を登録しました。"
        : `予定を登録しました。${saved.message}`,
    });
  };

  // 読み取った用紙をすべて登録し終えたら（画像・履歴の保存が済んでから）画面を閉じる
  const allDone =
    cards.length > 0 &&
    failed.length === 0 &&
    phase.kind === "result" &&
    cards.every((c) => c.status === "registered" && c.history !== "saving");
  useEffect(() => {
    if (!allDone) {
      return;
    }
    const timer = window.setTimeout(() => {
      onCompleted?.(cards.length);
      onClose();
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [allDone, cards.length, onClose, onCompleted]);

  const openInDetailForm = (card: SlipCard) => {
    const form = card.form;
    onRegister({
      schedule_date: form.multiDay ? form.startDate : form.date,
      customer_name: form.customer,
      site_name: form.site,
      equipment_name: form.equipment,
      inspection_type: form.inspection,
      member_ids: form.memberIds,
      notes: form.notes,
      red_note: normalizeRedText(form.redNote),
      case_owner: normalizeCaseOwner(form.caseOwner),
      dateYearAssumed: card.scan.date.yearAssumed,
      dateMissing: form.multiDay ? !form.startDate : !form.date,
      multi_day: form.multiDay,
      series_start: form.multiDay ? form.startDate : undefined,
      series_end: form.multiDay ? form.endDate : undefined,
      include_holiday_dates: form.multiDay ? form.includeHolidayDates : undefined,
      equipment_units: normalizeEquipmentUnits([
        {
          equipment_name: form.equipment,
          inspection_type: form.inspection,
          member_ids: [],
        },
        ...form.extraUnits.map((unit) => ({
          equipment_name: unit.equipment,
          inspection_type: unit.inspection,
          member_ids: unit.separateMembers ? unit.memberIds : [],
        })),
      ]),
      equipment_name_2: form.extraUnits[0]?.equipment,
      inspection_type_2: form.extraUnits[0]?.inspection,
      equipment2_member_ids:
        form.extraUnits[0]?.separateMembers ? form.extraUnits[0].memberIds : undefined,
    });
  };

  const resetToSelect = () => {
    setPhase({ kind: cards.length > 0 || failed.length > 0 ? "result" : "select" });
  };

  if (useLegacy) {
    return (
      <PaperScanLegacyDialog
        onClose={onClose}
        members={members}
        defaultYear={defaultYear}
        onRegister={onRegister}
      />
    );
  }

  const registeredCount = cards.filter((c) => c.status === "registered").length;
  const busy = phase.kind === "busy";

  const fileInputs = (
    <>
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
        multiple
        onChange={handleFileChange}
        className="hidden"
      />
    </>
  );

  return (
    <div
      className="app-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="paper-scan-title"
      onClick={() => {
        if (cards.length === 0 && failed.length === 0 && !busy) {
          onClose();
        }
      }}
    >
      <div
        className="app-modal-panel sm:max-w-6xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="app-modal-header flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 id="paper-scan-title" className="text-2xl font-bold sm:text-3xl">
            紙の予定を読み取る
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="閉じる"
            className="min-h-14 rounded-xl border-2 border-slate-300 px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            ✕ 閉じる
          </button>
        </div>

        <div className="app-modal-body px-5 py-5">
          {fileInputs}
          {cameraOpen && (
            <CameraCapture
              onCancel={() => setCameraOpen(false)}
              onDone={(files) => {
                setCameraOpen(false);
                void handleFiles(files);
              }}
              onUseNativeCamera={() => {
                setCameraOpen(false);
                cameraInputRef.current?.click();
              }}
            />
          )}

          {phase.kind === "select" && (
            <div className="space-y-5">
              <p className="text-xl text-slate-700">
                点検予定の紙を撮影するか、保存してある写真を選んでください。
                <span className="font-bold">1枚の写真に何枚か写っていても、用紙ごとに読み取ります。</span>
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={openCamera}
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
                  写真を選択（複数可）
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <ShootingGuideIllustration />
                <p className="min-w-56 flex-1 text-lg text-slate-700">
                  <span className="font-bold">用紙全体と外枠の罫線が写るように撮影してください。</span>
                  カメラ画面の赤い四隅（横幅の約9割）に用紙を合わせるのが目安です。多少はみ出しても、写っていれば読み取れます。
                </p>
              </div>
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="min-h-12 text-lg font-bold text-emerald-800 underline underline-offset-4"
              >
                端末のカメラアプリで撮影する
              </button>
              <ul className="list-disc space-y-1 pl-6 text-lg text-slate-600">
                <li>用紙全体が入るように、明るい場所でまっすぐ撮影してください。</li>
                <li>印字も手書きも読み取れます。赤い文字（3日目/3日など）は「赤文字メモ」に入れます。検収印は読み取りません。</li>
                <li>写真は端末の中で処理し、外部のサービスには送りません。</li>
                <li>読み取り結果は必ず確認・修正してから登録してください（自動では登録されません）。</li>
              </ul>
            </div>
          )}

          {phase.kind === "busy" && (
            <div
              className="rounded-xl border-2 border-emerald-200 bg-emerald-50 px-4 py-5"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="h-7 w-7 shrink-0 animate-spin rounded-full border-4 border-emerald-200 border-t-emerald-700"
                />
                <span className="text-xl font-bold text-emerald-950">{phase.message}</span>
              </div>
              {phase.ratio !== undefined && (
                <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-emerald-100">
                  <div
                    className="h-full rounded-full bg-emerald-700 transition-[width] duration-200"
                    style={{ width: `${Math.round(phase.ratio * 100)}%` }}
                  />
                </div>
              )}
              <p className="mt-2 text-base text-emerald-900">
                初めて使うときは、読み取り用のデータ（約36MB）の読み込みに少し時間がかかります。
              </p>
            </div>
          )}

          {phase.kind === "fatal" && (
            <div className="space-y-4">
              <p className="rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
                {phase.message}
              </p>
              <div className="flex flex-wrap gap-3">
                <button type="button" onClick={resetToSelect} className={PRIMARY_BUTTON_CLASS}>
                  やり直す
                </button>
                <button type="button" onClick={() => setUseLegacy(true)} className={SECONDARY_BUTTON_CLASS}>
                  従来方式（印字向け）で読み取る
                </button>
              </div>
            </div>
          )}

          {phase.kind === "result" && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-2xl font-bold">
                  読み取り結果（{cards.length}枚{failed.length > 0 ? `／位置の指定が必要 ${failed.length}件` : ""}）
                </h3>
                <span className="text-base text-slate-500">
                  登録済み {registeredCount}枚 ／ 処理時間 {(totalMs / 1000).toFixed(1)}秒
                </span>
              </div>
              <p className="rounded-xl border-2 border-amber-200 bg-amber-50 px-3 py-2 text-base text-amber-950">
                用紙の画像と見比べて、内容を直してから「この予定を登録」を押してください。
                <span className="mt-1 block font-bold">黄色い枠の項目は、読み取りに自信がないか未入力です。</span>
              </p>
              {allDone && (
                <p className="rounded-xl bg-emerald-700 px-4 py-3 text-xl font-bold text-white" role="status">
                  ✓ すべての用紙を予定に登録しました。この画面を閉じます…
                </p>
              )}
              {notice && (
                <p className="rounded-xl bg-amber-100 px-4 py-3 text-lg font-bold text-amber-900" role="status">
                  {notice}
                </p>
              )}

              {failed.map((item) => {
                const entry = photos.current.get(item.batchId);
                return (
                  <section
                    key={item.key}
                    aria-label="用紙の位置の指定"
                    className="rounded-2xl border-2 border-amber-400 bg-amber-50/40 p-4"
                  >
                    <h4 className="mb-2 text-xl font-bold">
                      用紙の位置を指定してください
                      <span className="ml-2 text-base font-normal text-slate-500 break-all">{item.photoName}</span>
                    </h4>
                    <p className="mb-3 rounded-xl border border-amber-300 bg-amber-100 px-3 py-2 text-base font-bold text-amber-950">
                      用紙の表（日付・依頼者・出頭先・作業の4行）の位置を、自動では確かめられませんでした。
                      誤った場所を読み取らないよう、読み取りは行っていません。用紙の四隅を合わせてから読み取ってください。
                      {item.problems.length > 0 && (
                        <span className="mt-1 block font-normal">（確認できなかった点：{item.problems.join(" ")}）</span>
                      )}
                    </p>
                    {entry ? (
                      <SlipRegionEditor
                        photoUrl={entry.url}
                        width={entry.image.width}
                        height={entry.image.height}
                        quad={item.suggestedQuad}
                        wholeQuad={entry.wholeQuad}
                        busy={item.reading}
                        applyLabel="この範囲で読み取る"
                        onApply={(quad) => void readFailedPhoto(item, quad)}
                      />
                    ) : (
                      <p className="text-lg text-slate-700">写真が残っていません。撮り直してください。</p>
                    )}
                    {item.error && (
                      <p className="mt-3 rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
                        {item.error}
                      </p>
                    )}
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() => removeFailed(item.key)}
                        disabled={item.reading}
                        className={SECONDARY_BUTTON_CLASS}
                      >
                        この写真を除外
                      </button>
                    </div>
                  </section>
                );
              })}

              {cards.length === 0 && failed.length === 0 && (
                <p className="rounded-xl border-2 border-slate-200 bg-slate-50 px-4 py-4 text-lg text-slate-700">
                  すべての用紙を除外しました。写真を追加してください。
                </p>
              )}

              {cards.map((card, i) => {
                const { form, initial, scan } = card;
                const registered = card.status === "registered";
                const locked = card.status !== "editing";
                const verified = scan.layoutVerified;
                const customerFlag = fieldFlag(scan.requester, form.customer, initial.customer, verified);
                const siteFlag = fieldFlag(scan.site, form.site, initial.site, verified);
                const modelFlag = fieldFlag(scan.work.model, form.equipment, initial.equipment, verified);
                const modelUncertain = Boolean(scan.work.model.uncertain) && form.equipment === initial.equipment;
                const redSuspicious =
                  Boolean(form.redNote.trim()) && form.redNote === initial.redNote && !isValidRedText(form.redNote);
                const redChoices = redNoteCandidates(form.redNote, dictionary.redNotes, 4, dictionary).map((c) => c.value);
                // 型番が空でも、作業内容（月次点検など）や点検周期が書かれていることがある
                const modelBlankText = hasWorkContent(scan)
                  ? "型番の記載なし（作業内容などは下に読み取っています）。"
                  : "作業欄は空欄です（型番・作業内容の記載なし）。";
                const inspectionBlank =
                  scan.work.inspection.blank && form.inspection === initial.inspection && verified;
                const unmatchedInspection =
                  !form.inspection && scan.work.inspection.rawText && form.inspection === initial.inspection;
                const dateMissing = form.multiDay
                  ? !isValidDateKey(form.startDate) || !isValidDateKey(form.endDate)
                  : !isValidDateKey(form.date);
                return (
                  <section
                    key={card.key}
                    aria-label={`用紙 ${i + 1}`}
                    className={`rounded-2xl border-2 p-4 ${
                      registered ? "border-emerald-300 bg-emerald-50/40" : "border-slate-300 bg-white"
                    }`}
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xl font-bold">
                        用紙 {i + 1}
                        <span className="ml-2 text-base font-normal text-slate-500 break-all">{card.photoName}</span>
                      </h4>
                      {registered && (
                        <span className="rounded-full bg-emerald-700 px-4 py-1 text-lg font-bold text-white">
                          ✓ 登録済み
                        </span>
                      )}
                    </div>

                    {scan.warnings.map((w) => (
                      <p key={w} className="mb-2 rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-base font-bold text-blue-900">
                        {w}
                      </p>
                    ))}

                    {scan.manual && !card.editor && (
                      <p className="mb-2 text-base font-bold text-slate-600">
                        ※ 読み取る範囲・罫線を、手動で指定した結果です。
                      </p>
                    )}
                    {card.editor === "region" && photos.current.get(card.batchId) && (
                      <SlipRegionEditor
                        photoUrl={photos.current.get(card.batchId)!.url}
                        width={photos.current.get(card.batchId)!.image.width}
                        height={photos.current.get(card.batchId)!.image.height}
                        quad={scan.quad}
                        autoQuad={card.autoQuad}
                        wholeQuad={photos.current.get(card.batchId)!.wholeQuad}
                        busy={card.rereading}
                        applyLabel="この範囲で読み取り直す"
                        onApply={(quad) => void rereadRegion(card, quad)}
                        onCancel={() => patchCard(card.key, { editor: null })}
                      />
                    )}
                    {card.editor === "layout" && (
                      <SlipLayoutEditor
                        imageUrl={card.slipUrl}
                        width={scan.image.width}
                        height={scan.image.height}
                        lines={scan.lines}
                        autoLines={card.autoLines}
                        defaultLines={defaultLines(scan.image.width, scan.image.height)}
                        busy={card.rereading}
                        onApply={(lines) => void rereadLayout(card, lines)}
                        onCancel={() => patchCard(card.key, { editor: null })}
                      />
                    )}
                    <div className={`grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] ${card.editor ? "hidden" : ""}`}>
                      <div className="lg:sticky lg:top-0 lg:self-start">
                        <p className="mb-1 text-base font-bold text-slate-600">用紙の画像（傾きを補正）</p>
                        <div className="overflow-hidden rounded-xl border-2 border-slate-200 bg-slate-100 p-1.5">
                          {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内で作った画像（data URL）を表示するため next/image は使えない */}
                          <img src={card.slipUrl} alt={`用紙 ${i + 1} の画像`} className="h-auto w-full object-contain" />
                        </div>
                      </div>

                      <fieldset disabled={locked} className="min-w-0 space-y-4 disabled:opacity-70">
                        <div>
                          <span className={LABEL_CLASS}>予定の期間</span>
                          <CellThumb src={card.cellUrls.date} label="日付" />
                          <div className="mb-3 flex flex-wrap gap-2">
                            <button
                              type="button"
                              aria-pressed={!form.multiDay}
                              onClick={() =>
                                updateForm(card.key, {
                                  multiDay: false,
                                  date: form.startDate || form.date,
                                })
                              }
                              className={`min-h-12 rounded-xl border-2 px-4 text-lg font-bold ${
                                !form.multiDay
                                  ? "border-sky-800 bg-sky-800 text-white"
                                  : "border-sky-300 bg-white text-sky-900"
                              }`}
                            >
                              1日予定
                            </button>
                            <button
                              type="button"
                              aria-pressed={form.multiDay}
                              onClick={() => {
                                const base = isValidDateKey(form.date) ? form.date : form.startDate;
                                updateForm(card.key, {
                                  multiDay: true,
                                  startDate: base,
                                  endDate:
                                    isValidDateKey(form.endDate) && form.endDate >= base
                                      ? form.endDate
                                      : base,
                                });
                              }}
                              className={`min-h-12 rounded-xl border-2 px-4 text-lg font-bold ${
                                form.multiDay
                                  ? "border-sky-800 bg-sky-800 text-white"
                                  : "border-sky-300 bg-white text-sky-900"
                              }`}
                            >
                              複数日予定
                            </button>
                          </div>
                          {form.multiDay ? (
                            <div className="space-y-3">
                              <div className="flex flex-wrap items-end gap-3">
                                <label className="block">
                                  <span className="mb-1 block text-base font-bold text-slate-800">開始日</span>
                                  <input
                                    type="date"
                                    value={form.startDate}
                                    onChange={(e) => {
                                      const next = e.target.value;
                                      updateForm(card.key, {
                                        startDate: next,
                                        date: next,
                                        endDate:
                                          isValidDateKey(form.endDate) && form.endDate >= next
                                            ? form.endDate
                                            : next,
                                      });
                                    }}
                                    className={`${INPUT_CLASS} sm:max-w-xs`}
                                  />
                                </label>
                                <span className="pb-3 text-xl text-slate-500">〜</span>
                                <label className="block">
                                  <span className="mb-1 block text-base font-bold text-slate-800">終了日</span>
                                  <input
                                    type="date"
                                    value={form.endDate}
                                    onChange={(e) => updateForm(card.key, { endDate: e.target.value })}
                                    className={`${INPUT_CLASS} sm:max-w-xs`}
                                  />
                                </label>
                              </div>
                              {isValidDateKey(form.startDate) &&
                                isValidDateKey(form.endDate) &&
                                form.endDate >= form.startDate && (
                                  <ScanWorkDayPreview
                                    startDate={form.startDate}
                                    endDate={form.endDate}
                                    includeHolidayDates={form.includeHolidayDates}
                                    overrides={overrides}
                                    onToggleHoliday={(day) => toggleIncludeHoliday(card.key, day)}
                                  />
                                )}
                            </div>
                          ) : (
                            <>
                              <input
                                id={`${card.key}-date`}
                                type="date"
                                value={form.date}
                                onChange={(e) =>
                                  updateForm(card.key, {
                                    date: e.target.value,
                                    startDate: e.target.value,
                                    endDate: e.target.value,
                                  })
                                }
                                className={`${INPUT_CLASS} sm:max-w-xs ${borderClass(null, dateMissing)}`}
                              />
                              {dateMissing && (
                                <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-base font-bold text-amber-900">
                                  日付を選んでください（読み取り：{scan.date.raw || "なし"}）。
                                </p>
                              )}
                              {!dateMissing && form.date === initial.date && scan.date.yearAssumed && (
                                <p className="mt-1 rounded-lg border border-blue-300 bg-blue-50 px-2.5 py-1 text-base font-bold text-blue-900">
                                  年は用紙に書かれていないため補いました：{form.date.slice(0, 4)}年（今日以降で最も近い日付）
                                </p>
                              )}
                              {!dateMissing && form.date === initial.date && scan.date.isPast && (
                                <p className="mt-1 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1 text-base font-bold text-red-800">
                                  用紙に書かれた日付が今日より前です。年を確認してください。
                                </p>
                              )}
                            </>
                          )}
                        </div>

                        <div>
                          <label htmlFor={`${card.key}-customer`} className={LABEL_CLASS}>
                            依頼者
                          </label>
                          <CellThumb src={card.cellUrls.requester} label="依頼者" />
                          <input
                            id={`${card.key}-customer`}
                            type="text"
                            value={form.customer}
                            onChange={(e) => updateForm(card.key, { customer: e.target.value })}
                            className={`${INPUT_CLASS} ${borderClass(customerFlag)}`}
                          />
                          <FlagNote flag={customerFlag} blankText="依頼者の記載なし。" />
                          <CandidateChips
                            label="候補："
                            values={scan.requester.candidates.map((c) => c.value)}
                            current={form.customer}
                            onPick={(v) => updateForm(card.key, { customer: v })}
                          />
                        </div>

                        <div>
                          <label htmlFor={`${card.key}-site`} className={LABEL_CLASS}>
                            出頭先
                          </label>
                          <CellThumb src={card.cellUrls.site} label="出頭先" />
                          <input
                            id={`${card.key}-site`}
                            type="text"
                            value={form.site}
                            onChange={(e) => updateForm(card.key, { site: e.target.value })}
                            className={`${INPUT_CLASS} ${borderClass(siteFlag)}`}
                          />
                          <FlagNote flag={siteFlag} blankText="出頭先の記載なし。" />
                          <CandidateChips
                            label="候補："
                            values={scan.site.candidates.map((c) => c.value)}
                            current={form.site}
                            onPick={(v) => updateForm(card.key, { site: v })}
                          />
                        </div>

                        <div>
                          <label htmlFor={`${card.key}-equipment`} className={LABEL_CLASS}>
                            機器名・型番
                          </label>
                          <CellThumb src={card.cellUrls.work} label="作業欄" />
                          <input
                            id={`${card.key}-equipment`}
                            type="text"
                            value={form.equipment}
                            onChange={(e) => updateForm(card.key, { equipment: e.target.value })}
                            className={`${INPUT_CLASS} ${borderClass(modelFlag)}`}
                          />
                          {modelUncertain ? (
                            <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-base font-bold text-amber-900">
                              型番を確定できませんでした（読み取り：{scan.work.model.rawText}）。紛らわしい文字（O/0・I/1・S/5・Ⅱ/Ⅲ
                              など）の読み分けが割れています。画像と見比べて、候補から選ぶか入力してください。
                            </p>
                          ) : (
                            <FlagNote flag={modelFlag} blankText={modelBlankText} />
                          )}
                          <CandidateChips
                            label={modelUncertain ? "型番の候補：" : "候補："}
                            values={scan.work.model.candidates.map((c) => c.value)}
                            current={form.equipment}
                            onPick={(v) => updateForm(card.key, { equipment: v })}
                          />
                        </div>

                        <div>
                          <label htmlFor={`${card.key}-inspection`} className={LABEL_CLASS}>
                            点検区分（作業内容）
                          </label>
                          <input
                            id={`${card.key}-inspection`}
                            type="text"
                            value={form.inspection}
                            onChange={(e) => updateForm(card.key, { inspection: e.target.value })}
                            placeholder="例：中間 / 整備 / 洗浄 / 3年点検"
                            className={`${INPUT_CLASS} ${borderClass(unmatchedInspection ? "low" : inspectionBlank ? "blank" : null)}`}
                          />
                          {unmatchedInspection && (
                            <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-base font-bold text-amber-900">
                              「{scan.work.inspection.rawText}」と読み取りました。作業内容を選ぶか入力してください。
                            </p>
                          )}
                          {inspectionBlank && !unmatchedInspection && (
                            <p className="mt-1 text-base text-slate-500">作業内容（月次点検など）の記載なし。</p>
                          )}
                          <CandidateChips
                            label="選ぶ："
                            values={[
                              ...scan.work.inspection.candidates.map((c) => c.value),
                              ...inspectionChoices,
                              ...INSPECTION_TYPE_PRESETS,
                            ].filter((v, idx, all) => all.indexOf(v) === idx)}
                            current={form.inspection}
                            onPick={(v) => updateForm(card.key, { inspection: v })}
                          />
                          {form.extraUnits.map((unit, index) => (
                            <div
                              key={`${card.key}-extra-${index}`}
                              className="mt-4 space-y-3 rounded-2xl border-2 border-sky-300 bg-sky-50/70 p-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-lg font-bold text-slate-900">
                                  {index + 2}台目の機器
                                </p>
                                <button
                                  type="button"
                                  onClick={() => removeExtraUnit(card.key, index)}
                                  className="min-h-10 rounded-xl border-2 border-slate-300 bg-white px-3 text-base font-bold text-slate-700"
                                >
                                  この機器を削除
                                </button>
                              </div>
                              <div>
                                <label
                                  htmlFor={`${card.key}-equipment-${index + 2}`}
                                  className={LABEL_CLASS}
                                >
                                  機器名・型番（{index + 2}台目）
                                </label>
                                <input
                                  id={`${card.key}-equipment-${index + 2}`}
                                  type="text"
                                  value={unit.equipment}
                                  onChange={(e) =>
                                    patchExtraUnit(card.key, index, { equipment: e.target.value })
                                  }
                                  className={INPUT_CLASS}
                                  placeholder={`例：${index + 2}台目の型番`}
                                />
                              </div>
                              <div>
                                <label
                                  htmlFor={`${card.key}-inspection-${index + 2}`}
                                  className={LABEL_CLASS}
                                >
                                  点検・作業内容（{index + 2}台目）
                                </label>
                                <div className="mb-2 flex flex-wrap gap-2">
                                  {INSPECTION_TYPE_PRESETS.map((preset) => {
                                    const selected = unit.inspection === preset;
                                    return (
                                      <button
                                        key={preset}
                                        type="button"
                                        aria-pressed={selected}
                                        onClick={() =>
                                          patchExtraUnit(card.key, index, {
                                            inspection: selected ? "" : preset,
                                          })
                                        }
                                        className={`min-h-12 rounded-xl border-2 px-4 text-lg font-bold ${
                                          selected
                                            ? "border-orange-700 bg-orange-600 text-white"
                                            : "border-orange-300 bg-white text-orange-800"
                                        }`}
                                      >
                                        {preset}
                                      </button>
                                    );
                                  })}
                                </div>
                                <input
                                  id={`${card.key}-inspection-${index + 2}`}
                                  type="text"
                                  value={unit.inspection}
                                  onChange={(e) =>
                                    patchExtraUnit(card.key, index, { inspection: e.target.value })
                                  }
                                  className={INPUT_CLASS}
                                  placeholder={`${index + 2}台目の作業内容`}
                                />
                              </div>
                              {!form.multiDay && (
                              <>
                              <label className="flex items-center gap-3 text-lg font-bold text-slate-800">
                                <input
                                  type="checkbox"
                                  checked={unit.separateMembers}
                                  onChange={(e) =>
                                    patchExtraUnit(card.key, index, {
                                      separateMembers: e.target.checked,
                                      memberIds: e.target.checked ? unit.memberIds : [],
                                    })
                                  }
                                  className="h-5 w-5"
                                />
                                {index + 2}台目の担当者を別に指定する
                              </label>
                              {unit.separateMembers && (
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                  {selectableMembers.map((member) => {
                                    const selected = unit.memberIds.includes(member.id);
                                    return (
                                      <button
                                        key={member.id}
                                        type="button"
                                        aria-pressed={selected}
                                        onClick={() =>
                                          toggleExtraUnitMember(card.key, index, member.id)
                                        }
                                        className={`min-h-12 rounded-xl border-2 px-2 text-lg font-bold ${
                                          selected
                                            ? "border-sky-800 bg-sky-700 text-white"
                                            : "border-slate-300 bg-white text-slate-900"
                                        }`}
                                      >
                                        {selected ? "✓ " : ""}
                                        {member.name}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                              </>
                              )}
                            </div>
                          ))}
                          {form.extraUnits.length + 1 < MAX_EQUIPMENT_UNITS && (
                            <button
                              type="button"
                              onClick={() => addExtraUnit(card.key)}
                              className="mt-3 min-h-12 w-full rounded-xl border-2 border-dashed border-sky-500 bg-sky-50 px-4 text-lg font-bold text-sky-900 hover:bg-sky-100"
                            >
                              ＋ 機器追加
                            </button>
                          )}
                        </div>

                        <div>
                          <span className={LABEL_CLASS}>案件担当者（ハンコ）</span>
                          <p className="mb-2 text-base text-slate-600">
                            現場の作業担当者とは別です。読み取り結果からは自動で決めません。
                          </p>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6">
                            {CASE_OWNERS.map((name) => {
                              const selected = form.caseOwner === name;
                              return (
                                <button
                                  key={name}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() =>
                                    updateForm(card.key, { caseOwner: selected ? "" : name })
                                  }
                                  className={`min-h-14 rounded-xl border-2 px-2 text-xl font-bold ${
                                    selected
                                      ? "border-red-800 bg-red-700 text-white"
                                      : "border-red-200 bg-white text-red-800 hover:bg-red-50"
                                  }`}
                                >
                                  {selected ? "✓ " : ""}
                                  {name}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              aria-pressed={!form.caseOwner}
                              onClick={() => updateForm(card.key, { caseOwner: "" })}
                              className={`min-h-14 rounded-xl border-2 px-2 text-xl font-bold ${
                                !form.caseOwner
                                  ? "border-slate-600 bg-slate-600 text-white"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                              }`}
                            >
                              指定なし
                            </button>
                          </div>
                        </div>

                        <div>
                          {form.multiDay ? (
                            <p className="rounded-xl bg-slate-50 px-3 py-2 text-base text-slate-700">
                              連続日程の登録では、現場担当者は入れません。今日の配置で、その日ごとに決めてください。
                            </p>
                          ) : (
                          <>
                          <span className={LABEL_CLASS}>
                            {form.extraUnits.length > 0
                              ? "作業担当者（共通）"
                              : "担当者（お客様先へ行く人）"}
                            <span className="ml-2 text-base font-normal text-slate-500">任意</span>
                          </span>
                          {selectableMembers.length === 0 ? (
                            <p className="text-base text-slate-600">社員マスタがありません。</p>
                          ) : (
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                              {selectableMembers.map((member) => {
                                const selected = form.memberIds.includes(member.id);
                                return (
                                  <button
                                    key={member.id}
                                    type="button"
                                    onClick={() => toggleMember(card.key, member.id)}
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
                          <p className="mt-1 text-base text-slate-500">
                            まだ決まっていなければ、選ばずに登録できます（自動では割り当てません）。担当者はあとから「今日の配置」や予定の編集で設定・変更できます。
                          </p>
                          </>
                          )}
                        </div>

                        <div>
                          <label htmlFor={`${card.key}-red`} className={LABEL_CLASS}>
                            <span className="text-red-600">赤文字メモ</span>
                            <span className="ml-2 text-base font-normal text-slate-500">（月間予定に赤で表示）</span>
                          </label>
                          <input
                            id={`${card.key}-red`}
                            type="text"
                            value={form.redNote}
                            onChange={(e) => updateForm(card.key, { redNote: e.target.value })}
                            placeholder="例：1日目 / 3日目/3日"
                            className={`${INPUT_CLASS} font-bold text-red-600 ${borderClass(redSuspicious ? "low" : null)}`}
                          />
                          {redSuspicious && (
                            <p className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-base font-bold text-amber-900">
                              「n日目」「n日目/n日」の形になっていません。読み間違いの可能性があります（例：日日→日目）。
                            </p>
                          )}
                          <CandidateChips
                            label="補正候補："
                            values={redChoices}
                            current={form.redNote}
                            onPick={(v) => updateForm(card.key, { redNote: v })}
                          />
                          {!scan.red && !form.redNote && (
                            <p className="mt-1 text-base text-slate-500">赤文字は見つかりませんでした。</p>
                          )}
                        </div>

                        <div>
                          <label htmlFor={`${card.key}-notes`} className={LABEL_CLASS}>
                            備考
                          </label>
                          <textarea
                            id={`${card.key}-notes`}
                            value={form.notes}
                            onChange={(e) => updateForm(card.key, { notes: e.target.value })}
                            rows={3}
                            className={`${INPUT_CLASS} ${borderClass(null)}`}
                          />
                          <p className="mt-1 text-base text-slate-500">
                            点検周期・補足（括弧書き）をまとめています（赤文字は上の「赤文字メモ」）。
                          </p>
                        </div>
                      </fieldset>
                    </div>

                    {card.error && (
                      <p className="mt-3 rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
                        {card.error}
                      </p>
                    )}
                    {card.notice && (
                      <p
                        className={`mt-3 rounded-xl px-4 py-3 text-lg font-bold ${
                          registered && card.history !== "failed"
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-amber-100 text-amber-900"
                        }`}
                        role="status"
                      >
                        {registered ? "✓ " : ""}
                        {card.notice}
                        {card.history === "saving" && (
                          <span className="mt-1 block text-base font-normal">画像と読み取り履歴を保存しています…</span>
                        )}
                        {registered && card.history === "failed" && (
                          <span className="mt-1 block text-base font-normal">
                            予定は登録済みです。もう一度登録する必要はありません。
                          </span>
                        )}
                      </p>
                    )}
                    {card.duplicateNote && !registered && (
                      <div className="mt-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3" role="alert">
                        <p className="text-lg font-bold text-amber-950">{card.duplicateNote}</p>
                        <p className="mt-1 text-base text-amber-950">
                          同じ日に同じ会社へ行く別の予定であれば、そのまま登録できます。同じ用紙を読み直した場合は登録しないでください。
                        </p>
                        <div className="mt-2 flex flex-wrap gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              patchCard(card.key, { duplicateNote: null });
                              void registerCard(card.key, true);
                            }}
                            disabled={locked}
                            className={PRIMARY_BUTTON_CLASS}
                          >
                            別の予定として登録する
                          </button>
                          <button
                            type="button"
                            onClick={() => removeCard(card.key)}
                            disabled={locked}
                            className={SECONDARY_BUTTON_CLASS}
                          >
                            登録しない（この用紙を除外）
                          </button>
                        </div>
                      </div>
                    )}

                    {card.photoDebug && <PaperScanDebugPanel scan={scan} photo={card.photoDebug} />}

                    {registered && (
                      <div className="mt-4">
                        <button type="button" disabled className={`${PRIMARY_BUTTON_CLASS} disabled:opacity-100 bg-emerald-800`}>
                          ✓ 登録済み
                        </button>
                      </div>
                    )}
                    {!registered && (
                      <div className="mt-4 flex flex-wrap gap-3">
                        <button
                          type="button"
                          onClick={() => void registerCard(card.key)}
                          disabled={locked || Boolean(card.duplicateNote)}
                          aria-busy={card.status === "saving"}
                          className={PRIMARY_BUTTON_CLASS}
                        >
                          {card.status === "saving" ? "登録中…" : "この予定を登録"}
                        </button>
                        <button
                          type="button"
                          onClick={() => openInDetailForm(card)}
                          disabled={locked}
                          className={SECONDARY_BUTTON_CLASS}
                        >
                          詳細フォームで開く
                        </button>
                        <button
                          type="button"
                          onClick={() => patchCard(card.key, { editor: card.editor === "region" ? null : "region" })}
                          disabled={locked || card.rereading}
                          className={SECONDARY_BUTTON_CLASS}
                        >
                          読み取り範囲を調整
                        </button>
                        <button
                          type="button"
                          onClick={() => patchCard(card.key, { editor: card.editor === "layout" ? null : "layout" })}
                          disabled={locked || card.rereading}
                          className={SECONDARY_BUTTON_CLASS}
                        >
                          項目の位置を調整
                        </button>
                        {scan.manual && (
                          <button
                            type="button"
                            onClick={() => addManualRegion(card)}
                            disabled={locked}
                            className={SECONDARY_BUTTON_CLASS}
                          >
                            同じ写真の別の用紙を追加
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => removeCard(card.key)}
                          disabled={locked}
                          className={SECONDARY_BUTTON_CLASS}
                        >
                          この用紙を除外
                        </button>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>

        {phase.kind === "result" && (
          <div className="app-modal-footer flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
            <button
              type="button"
              onClick={() => libraryInputRef.current?.click()}
              className={SECONDARY_BUTTON_CLASS}
            >
              写真を追加
            </button>
            <button type="button" onClick={openCamera} className={SECONDARY_BUTTON_CLASS}>
              カメラで追加
            </button>
            <button type="button" onClick={onClose} className={`${SECONDARY_BUTTON_CLASS} sm:ml-auto`}>
              閉じる
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 撮影の目安（写真の枠に対して、用紙が横幅の約9割で、四隅を合わせる） */
function ShootingGuideIllustration() {
  return (
    <svg viewBox="0 0 160 120" className="h-24 w-32 shrink-0" role="img" aria-label="撮影の目安：用紙が写真の横幅の約9割">
      <rect x="2" y="2" width="156" height="116" rx="6" fill="#1e293b" />
      <rect x="9" y="38" width="142" height="64" fill="#f8fafc" />
      <path d="M16 54h128M16 70h128M16 86h128" stroke="#94a3b8" strokeWidth="2" />
      <path
        d="M9 52V38h14M137 38h14v14M151 88v14h-14M23 102H9V88"
        fill="none"
        stroke="#ef4444"
        strokeWidth="4"
      />
    </svg>
  );
}


function ScanWorkDayPreview({
  startDate,
  endDate,
  includeHolidayDates,
  overrides,
  onToggleHoliday,
}: {
  startDate: string;
  endDate: string;
  includeHolidayDates: string[];
  overrides: BusinessDayOverridesMap;
  onToggleHoliday: (day: string) => void;
}) {
  const workDates = workDatesBetween(startDate, endDate, overrides, includeHolidayDates) ?? [];
  const holidays = holidayDatesBetween(startDate, endDate, overrides) ?? [];
  return (
    <div className="rounded-xl border-2 border-sky-200 bg-white px-3 py-3">
      <p className="text-base font-bold text-slate-900">
        登録対象日：{workDates.length}日
        <span className="ml-2 text-sm font-normal text-slate-600">（営業日設定の休日は除く）</span>
      </p>
      {workDates.length > 0 ? (
        <p className="mt-2 text-sm leading-relaxed text-slate-800">
          {workDates.map((day) => `${day.slice(5).replace("-", "/")}（${weekdayLabelJa(day)}）`).join("、")}
        </p>
      ) : (
        <p className="mt-2 text-sm font-bold text-red-700">期間内に営業日がありません。</p>
      )}
      {holidays.length > 0 && (
        <div className="mt-3 border-t border-slate-200 pt-3">
          <p className="mb-2 text-sm font-bold text-slate-800">休日を登録日に含める</p>
          <div className="flex flex-wrap gap-2">
            {holidays.map((day) => {
              const selected = includeHolidayDates.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onToggleHoliday(day)}
                  className={`min-h-10 rounded-xl border-2 px-3 text-sm font-bold ${
                    selected
                      ? "border-amber-700 bg-amber-600 text-white"
                      : "border-slate-300 bg-slate-50 text-slate-800"
                  }`}
                >
                  {day.slice(5).replace("-", "/")}（{weekdayLabelJa(day)}）
                  {selected ? " 含める" : ""}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
