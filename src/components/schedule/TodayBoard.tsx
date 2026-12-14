"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { DayNoteDialog } from "@/components/schedule/DayNoteDialog";
import { DayOffDialog } from "@/components/schedule/DayOffDialog";
import { EmergencyDialog } from "@/components/schedule/EmergencyDialog";
import { MemberAssignDialog } from "@/components/schedule/MemberAssignDialog";
import { NameMagnet } from "@/components/schedule/NameMagnet";
const PaperScanDialog = dynamic(
  () => import("@/components/schedule/PaperScanDialog").then((mod) => mod.PaperScanDialog),
  { ssr: false }
);
import { ScanCompletedToast } from "@/components/schedule/ScanCompletedToast";
import type { ScheduleDialogTarget } from "@/components/schedule/ScheduleFormDialog";
const ScheduleFormDialog = dynamic(
  () => import("@/components/schedule/ScheduleFormDialog").then((mod) => mod.ScheduleFormDialog),
  { ssr: false }
);
import { useScheduleData } from "@/components/schedule/useScheduleData";
import { useScheduleDisplay } from "@/components/schedule/schedule-display";
import { useScheduleLiveSync } from "@/components/schedule/useScheduleLiveSync";
import { useScheduleDayInfo } from "@/components/schedule/useScheduleDayInfo";
import { useScheduleEmergencies } from "@/components/schedule/useScheduleEmergencies";
import {
  EMERGENCY_MISSING_MESSAGE,
  setScheduleEmergencyReturned,
  startScheduleEmergency,
} from "@/lib/supabase/schedule-emergencies";
import { DAY_INFO_MISSING_MESSAGE } from "@/lib/supabase/schedule-day-info";
import { saveSchedule, setScheduleReturned } from "@/lib/supabase/schedules";
import {
  SCHEDULE_ENTRY_TYPE_LABELS,
  scheduleRequesterNote,
  scheduleTitle,
  type Schedule,
  type ScheduleEmergency,
  type ScheduleEntryType,
  type ScheduleMember,
} from "@/lib/types/schedule";
import { subscribePaperScan } from "@/lib/utils/paper-scan-bridge";
import { visitLabelClass } from "@/lib/utils/schedule-colors";
import {
  dayOffConflictsWithSchedule,
  dayOffPeriodBadge,
  normalizeDayOffPeriod,
} from "@/lib/schedule/day-off-period";
import { readRememberedScheduleDate, rememberScheduleDate } from "@/lib/schedule/selected-date";
import { seriesAccent, seriesLabel } from "@/lib/schedule/series-display";
import { CaseOwnerStamp } from "@/components/schedule/CaseOwnerStamp";
import { isOfficeStaffMemberName } from "@/lib/schedule/office-staff";
import {
  compareMembers,
  compareSchedulesForDisplay,
  membersOfSchedule,
} from "@/lib/utils/schedule";
import {
  addDays,
  formatMonthDayWithWeekday,
  formatTimeRange,
  isValidDateKey,
  todayDateKey,
  weekdayOf,
} from "@/lib/utils/schedule-date";

/** 1行 = 行き先＋担当者（編集ボタン） | 帰社欄（8.5rem 固定） */
const ROW_GRID_CLASS = "grid w-full grid-cols-[minmax(0,1fr)_8.5rem]";
const ROW_CLASS = `${ROW_GRID_CLASS} border-b-2 border-slate-300 last:border-b-0`;
/**
 * 行き先の列は帰社欄も含めた行全体の約28%（狭い画面では最小幅まで縮み、広い画面では上限で止まる）。
 * この要素の幅は「行全体 − 帰社欄 8.5rem」なので、8.5rem を足し戻してから 28% を取る。
 */
const PLACE_GRID_CLASS =
  "grid w-full grid-cols-[clamp(6.5rem,calc((100%_+_8.5rem)*0.28),26rem)_minmax(0,1fr)]";
const RETURN_CELL_CLASS = "flex items-center justify-center border-l-2 border-slate-300 p-2";
const RETURN_ERROR_MESSAGE = "帰社状態を更新できませんでした。もう一度お試しください。";

const returnedTimeFormatter = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
});
const LABEL_CELL_CLASS =
  "flex min-w-0 flex-col justify-center border-r-4 border-slate-500 px-3 py-4 sm:px-5";
const MAGNET_CELL_CLASS =
  "flex min-h-28 min-w-0 flex-wrap content-center items-center gap-2 px-3 py-3 sm:gap-2.5 sm:px-5";
/** 未配置者行用（ラベルなし・コンパクト） */
const UNPLACED_LABEL_CELL_CLASS =
  "min-w-0 border-r-4 border-slate-400 bg-slate-100 px-3 py-1.5 sm:px-5";
const UNPLACED_MAGNET_CELL_CLASS =
  "flex min-h-0 min-w-0 flex-wrap content-center items-center gap-1.5 px-3 py-1.5 sm:gap-2 sm:px-5";

const LABEL_CELL_COLORS: Record<ScheduleEntryType, string> = {
  visit: "bg-sky-50",
  office: "bg-emerald-50",
  off: "bg-slate-100",
  exam: "bg-violet-100",
  training: "bg-sky-100",
  other: "bg-amber-50",
};

/** 事務所・休み・検定・研修・その他の見出しチップの色 */
const PLACE_CHIP_COLORS: Record<ScheduleEntryType, string> = {
  visit: "bg-blue-700",
  office: "bg-emerald-700",
  off: "bg-slate-500",
  exam: "bg-violet-600",
  training: "bg-sky-600",
  other: "bg-amber-700",
};

/** 日付をまたぐ休み希望を、今日の配置の「休み」欄に重ねるための仮の札（DB には保存しない） */
function virtualOffSchedule(date: string, memberIds: string[]): Schedule {
  return {
    id: `virtual-off-${date}`,
    schedule_date: date,
    entry_type: "off",
    customer_name: "",
    site_name: "",
    equipment_name: "",
    inspection_type: "",
    equipment_name_2: "",
    inspection_type_2: "",
    equipment2_member_ids: [],
    start_time: null,
    end_time: null,
    notes: "",
    red_note: "",
    source_type: "manual",
    source_id: null,
    returned_at: null,
    is_tentative: false,
    series_id: null,
    series_start: null,
    series_end: null,
    series_index: null,
    series_length: null,
    case_owner: null,
    created_at: "",
    updated_at: "",
    member_ids: memberIds,
  };
}

const NAV_BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-4 text-xl font-bold text-slate-800 hover:bg-slate-50 active:bg-slate-100";

function weekdayTextClass(date: string): string {
  const weekday = weekdayOf(date);
  if (weekday === 0) return "text-rose-700";
  if (weekday === 6) return "text-sky-700";
  return "text-slate-900";
}

/** 今日の配置（ホワイトボード1枚目）：お客様先ごとに行く人を表示 */
export function TodayBoard() {
  const searchParams = useSearchParams();
  const display = useScheduleDisplay();
  const today = todayDateKey();
  const paramDate = searchParams.get("date");
  const [clockDate, setClockDate] = useState(today);
  const [heldDate, setHeldDate] = useState<string | null>(null);
  const japanDayRef = useRef(today);
  useEffect(() => {
    if (!display.alwaysOn) return;
    setClockDate(todayDateKey());
    const timer = window.setInterval(() => {
      const next = todayDateKey();
      setClockDate((current) => (current === next ? current : next));
    }, 30000);
    return () => window.clearInterval(timer);
  }, [display.alwaysOn]);

  const applyHeldDate = useCallback((next: string) => {
    setHeldDate(next);
    rememberScheduleDate(next);
    const url = next === todayDateKey() ? "/schedule" : `/schedule?date=${next}`;
    if (`${window.location.pathname}${window.location.search}` !== url) {
      window.history.replaceState(null, "", url);
    }
  }, []);

  useLayoutEffect(() => {
    if (display.alwaysOn) return;
    if (isValidDateKey(paramDate)) {
      setHeldDate(paramDate);
      rememberScheduleDate(paramDate);
      return;
    }
    const remembered = readRememberedScheduleDate();
    const next = remembered ?? todayDateKey();
    applyHeldDate(next);
  }, [paramDate, display.alwaysOn, applyHeldDate]);

  useEffect(() => {
    const syncJapanDay = () => {
      const nextToday = todayDateKey();
      if (japanDayRef.current === nextToday) return;
      japanDayRef.current = nextToday;
      setClockDate(nextToday);
      if (!display.alwaysOn) applyHeldDate(nextToday);
    };
    const timer = window.setInterval(syncJapanDay, 30000);
    document.addEventListener("visibilitychange", syncJapanDay);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncJapanDay);
    };
  }, [applyHeldDate, display.alwaysOn]);

  const date = display.alwaysOn
    ? clockDate
    : heldDate ?? (isValidDateKey(paramDate) ? paramDate : today);
  const isToday = date === todayDateKey();
  const readOnly = display.readOnly;

  const { members, memberById, schedules, loading, error, reload } = useScheduleData(date, date);
  const {
    dayOffByDate,
    dayOffPeriodByDate,
    noteByDate,
    supported: dayInfoSupported,
    error: dayInfoError,
    reload: reloadDayInfo,
  } = useScheduleDayInfo(date, date);
  const dayOffIds = useMemo(() => dayOffByDate.get(date) ?? [], [dayOffByDate, date]);
  const dayOffPeriods = useMemo(() => dayOffPeriodByDate.get(date) ?? {}, [dayOffPeriodByDate, date]);
  const dayNote = noteByDate.get(date) ?? "";
  const [dayOffOpen, setDayOffOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const closeDayOff = useCallback(() => setDayOffOpen(false), []);
  const closeNote = useCallback(() => setNoteOpen(false), []);
  const handleDayInfoChanged = useCallback(() => {
    setDayOffOpen(false);
    setNoteOpen(false);
    void reloadDayInfo();
  }, [reloadDayInfo]);
  const [dialog, setDialog] = useState<ScheduleDialogTarget | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  /** 担当者の割り当てを開いている予定の id */
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [returningId, setReturningId] = useState<string | null>(null);
  const [returnError, setReturnError] = useState<string | null>(null);
  /** 突発対応：保存中の予定 id / 編集中の突発対応 id */
  const [emergencyBusyId, setEmergencyBusyId] = useState<string | null>(null);
  const [emergencyEditId, setEmergencyEditId] = useState<string | null>(null);
  /** 「＋ その他」の区分選択（お客様先・検定・研修・その他・突発） */
  const [otherMenuOpen, setOtherMenuOpen] = useState(false);
  /** state の更新前の連打も止める */
  const emergencyLockRef = useRef(false);
  const defaultYear = Number(date.slice(0, 4));

  const daySchedules = useMemo(
    () => schedules.filter((s) => s.schedule_date === date).sort(compareSchedulesForDisplay),
    [schedules, date]
  );

  const visitIds = useMemo(
    () => daySchedules.filter((s) => s.entry_type === "visit").map((s) => s.id),
    [daySchedules]
  );
  const {
    emergencies,
    supported: emergencySupported,
    error: emergencyError,
    reload: reloadEmergencies,
  } = useScheduleEmergencies(visitIds);
  const emergencyByScheduleId = useMemo(
    () => new Map(emergencies.map((e) => [e.schedule_id, e])),
    [emergencies]
  );
  const reloadAll = useCallback(async () => {
    await Promise.all([reload(), reloadEmergencies()]);
  }, [reload, reloadEmergencies]);
  const refreshLive = useCallback(async () => {
    await Promise.all([reload({ silent: true }), reloadDayInfo(), reloadEmergencies()]);
  }, [reload, reloadDayInfo, reloadEmergencies]);
  useScheduleLiveSync(date, date, refreshLive);
  const markUpdated = display.markUpdated;
  useEffect(() => {
    if (!loading) markUpdated();
  }, [loading, markUpdated]);

  // 休み・検定・研修・事務所・作業予定に配置されている人、休み希望の人は「予定が入っていない人」に出さない。
  // 衣笠・深澤・蔵元・塩田は事務所勤務のため、この一覧からも除外する。
  const unplacedMembers = useMemo(() => {
    const fullDayOffIds = dayOffIds.filter((id) => normalizeDayOffPeriod(dayOffPeriods[id]) === "all_day");
    const placed = new Set([...daySchedules.flatMap((s) => s.member_ids), ...fullDayOffIds]);
    return members
      .filter(
        (m) =>
          m.is_active &&
          !placed.has(m.id) &&
          !isOfficeStaffMemberName(m.name)
      )
      .sort(compareMembers);
  }, [daySchedules, dayOffIds, dayOffPeriods, members]);

  /**
   * 表示する行。休み希望者は「休み」欄に重ねて表示する（予定には書き込まない）。
   * 手動で登録した「休み」の札があればその行に、無ければ休み希望だけの行を作る。
   */
  const hasManualOff = daySchedules.some((s) => s.entry_type === "off");
  const displaySchedules = useMemo(() => {
    if (dayOffIds.length === 0 || hasManualOff) {
      return daySchedules;
    }
    return [...daySchedules, virtualOffSchedule(date, dayOffIds)].sort(compareSchedulesForDisplay);
  }, [daySchedules, dayOffIds, hasManualOff, date]);
  const dayOffSet = useMemo(() => new Set(dayOffIds), [dayOffIds]);

  /** 休み希望の人が、休み以外の予定にも割り当てられている（割り当ては変更しない。警告するだけ） */
  const dayOffConflicts = useMemo(() => {
    const result: { member: ScheduleMember; places: string[] }[] = [];
    for (const id of dayOffIds) {
      const member = memberById.get(id);
      if (!member) {
        continue;
      }
      const places = daySchedules
        .filter(
          (s) =>
            s.entry_type !== "off" &&
            s.member_ids.includes(id) &&
            dayOffConflictsWithSchedule(dayOffPeriods[id], s)
        )
        .map((s) => scheduleTitle(s));
      if (places.length > 0) {
        result.push({ member, places });
      }
    }
    return result.sort((a, b) => compareMembers(a.member, b.member));
  }, [dayOffIds, dayOffPeriods, daySchedules, memberById]);
  const conflictIds = useMemo(() => new Set(dayOffConflicts.map((c) => c.member.id)), [dayOffConflicts]);

  const goToDate = (nextDate: string) => {
    setReturnError(null);
    applyHeldDate(nextDate);
  };

  /** 帰社 ↔ 取り消し。DB に保存できてから読み直すので、失敗時は表示が変わらない */
  const toggleReturned = async (schedule: Schedule) => {
    if (returningId) {
      return;
    }
    setReturningId(schedule.id);
    setReturnError(null);
    try {
      await setScheduleReturned(schedule.id, schedule.returned_at === null);
      await reload();
    } catch (err) {
      console.error("[TodayBoard] set_schedule_returned failed", err);
      setReturnError(RETURN_ERROR_MESSAGE);
    } finally {
      setReturningId(null);
    }
  };

  /** 突発ボタン：元の予定は変えずに突発対応を作り、内容の入力画面を開く */
  const startEmergency = async (schedule: Schedule) => {
    if (emergencyLockRef.current) {
      return;
    }
    if (!emergencySupported) {
      setReturnError(EMERGENCY_MISSING_MESSAGE);
      return;
    }
    emergencyLockRef.current = true;
    setEmergencyBusyId(schedule.id);
    setReturnError(null);
    try {
      const id = await startScheduleEmergency(schedule.id);
      await reloadAll();
      setEmergencyEditId(id);
    } catch (err) {
      console.error("[TodayBoard] start emergency failed", err);
      setReturnError(err instanceof Error ? err.message : "突発対応を始められませんでした。");
    } finally {
      emergencyLockRef.current = false;
      setEmergencyBusyId(null);
    }
  };

  /**
   * 「その他」メニューから突発を追加：
   * 既存の突発対応機能を使うため、当日のお客様先予定（出頭先＝突発）を土台にしてから突発対応を開始する。
   */
  const startStandaloneEmergency = async () => {
    if (emergencyLockRef.current) {
      return;
    }
    if (!emergencySupported) {
      setReturnError(EMERGENCY_MISSING_MESSAGE);
      return;
    }
    emergencyLockRef.current = true;
    setOtherMenuOpen(false);
    setEmergencyBusyId("__new__");
    setReturnError(null);
    try {
      const scheduleId = await saveSchedule({
        schedule_date: date,
        entry_type: "visit",
        customer_name: "",
        site_name: "突発",
        equipment_name: "",
        inspection_type: "",
        start_time: null,
        end_time: null,
        notes: "",
        member_ids: [],
        is_tentative: false,
      });
      const emergencyId = await startScheduleEmergency(scheduleId);
      await reloadAll();
      setEmergencyEditId(emergencyId);
    } catch (err) {
      console.error("[TodayBoard] start standalone emergency failed", err);
      setReturnError(err instanceof Error ? err.message : "突発対応を始められませんでした。");
    } finally {
      emergencyLockRef.current = false;
      setEmergencyBusyId(null);
    }
  };

  /** 突発対応先からの帰社 ↔ 取り消し */
  const toggleEmergencyReturned = async (emergency: ScheduleEmergency) => {
    if (emergencyLockRef.current) {
      return;
    }
    emergencyLockRef.current = true;
    setEmergencyBusyId(emergency.schedule_id);
    setReturnError(null);
    try {
      await setScheduleEmergencyReturned(emergency.id, emergency.returned_at === null);
      await reloadAll();
    } catch (err) {
      console.error("[TodayBoard] set emergency returned failed", err);
      setReturnError(err instanceof Error ? err.message : RETURN_ERROR_MESSAGE);
    } finally {
      emergencyLockRef.current = false;
      setEmergencyBusyId(null);
    }
  };

  const editingEmergency = emergencies.find((e) => e.id === emergencyEditId) ?? null;
  const editingEmergencySchedule = editingEmergency
    ? (daySchedules.find((s) => s.id === editingEmergency.schedule_id) ?? null)
    : null;
  const closeEmergency = useCallback(() => setEmergencyEditId(null), []);
  const handleEmergencyChanged = useCallback(() => {
    setEmergencyEditId(null);
    void reloadAll();
  }, [reloadAll]);

  /** 事務所・休みは、その日の既存カードがあればそれを開く（同じ札を2枚作らない） */
  const openPlace = (entryType: ScheduleEntryType) => {
    const existing = daySchedules.find((s) => s.entry_type === entryType);
    setDialog(existing ? { schedule: existing, date } : { date, entryType });
  };

  const assigning = daySchedules.find((s) => s.id === assigningId) ?? null;
  const closeAssign = useCallback(() => setAssigningId(null), []);
  const handleAssigned = useCallback(() => {
    setAssigningId(null);
    void reload();
  }, [reload]);

  const closeDialog = useCallback(() => setDialog(null), []);
  const closeScan = useCallback(() => setScanOpen(false), []);
  /** 紙スキャンで全件登録して閉じたときの件数（完了表示用） */
  const [scanDone, setScanDone] = useState<number | null>(null);
  const dismissScanDone = useCallback(() => setScanDone(null), []);
  const handleSaved = useCallback(() => {
    setDialog(null);
    void reload();
  }, [reload]);

  // 共通ナビ「紙スキャン」から開く
  useEffect(() => subscribePaperScan(() => {
    if (!readOnly) setScanOpen(true);
  }), [readOnly]);

  /** 紙スキャンの確認結果 → 既存の予定登録フォームへ（この時点ではDB保存しない） */
  const handleOcrRegister = useCallback(
    (ocrDraft: NonNullable<ScheduleDialogTarget["ocrDraft"]>) => {
      setScanOpen(false);
      setDialog({
        date: ocrDraft.schedule_date || date,
        entryType: "visit",
        ocrDraft,
      });
    },
    [date]
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {!readOnly && (
        <button type="button" onClick={() => goToDate(addDays(date, -1))} className={NAV_BUTTON_CLASS}>
          ◀ 前の日
        </button>
        )}
        <div className="flex items-baseline gap-3">
          <h1 className={`text-3xl font-bold sm:text-4xl ${weekdayTextClass(date)}`}>
            {formatMonthDayWithWeekday(date)}
          </h1>
          {isToday && (
            <span className="rounded-lg bg-yellow-300 px-3 py-1 text-xl font-bold text-yellow-950">今日</span>
          )}
        </div>
        {!readOnly && (
        <button type="button" onClick={() => goToDate(addDays(date, 1))} className={NAV_BUTTON_CLASS}>
          次の日 ▶
        </button>
        )}
        {!readOnly && !isToday && (
          <button type="button" onClick={() => goToDate(today)} className={NAV_BUTTON_CLASS}>
            今日にもどる
          </button>
        )}

        {!readOnly && (
        <div className="flex w-full flex-wrap gap-2 lg:ml-auto lg:w-auto">
          <button
            type="button"
            onClick={() => openPlace("office")}
            className="min-h-16 rounded-xl border-2 border-emerald-600 bg-white px-4 text-xl font-bold text-emerald-800 hover:bg-emerald-50"
          >
            ＋ 事務所
          </button>
          <button
            type="button"
            onClick={() => openPlace("off")}
            className="min-h-16 rounded-xl border-2 border-slate-500 bg-white px-4 text-xl font-bold text-slate-700 hover:bg-slate-50"
          >
            ＋ 休み
          </button>
          <div className="relative">
            <button
              type="button"
              aria-expanded={otherMenuOpen}
              aria-haspopup="menu"
              onClick={() => setOtherMenuOpen((open) => !open)}
              className="min-h-16 rounded-xl border-2 border-amber-500 bg-amber-50 px-4 text-xl font-bold text-amber-900 hover:bg-amber-100"
            >
              ＋ その他
            </button>
            {otherMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-full z-30 mt-1 min-w-[12rem] rounded-xl border-2 border-amber-400 bg-white p-1 shadow-lg"
              >
                {(
                  [
                    ["visit", "お客様先"],
                    ["exam", "検定"],
                    ["training", "研修"],
                    ["other", "その他"],
                  ] as const
                ).map(([type, label]) => (
                  <button
                    key={type}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOtherMenuOpen(false);
                      if (type === "exam" || type === "training") {
                        openPlace(type);
                        return;
                      }
                      // お客様先・その他は同じ日に複数あり得るので、常に新規
                      setDialog({ date, entryType: type });
                    }}
                    className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-lg font-bold text-slate-800 hover:bg-amber-50"
                  >
                    {label || SCHEDULE_ENTRY_TYPE_LABELS[type]}
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  disabled={emergencyBusyId !== null}
                  onClick={() => void startStandaloneEmergency()}
                  className="flex min-h-12 w-full items-center rounded-lg bg-rose-50 px-3 text-left text-lg font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                >
                  突発
                </button>
              </div>
            )}
          </div>
        </div>
        )}
      </div>

      {/* この日の共通備考（月間予定で登録。ここからも編集できる） */}
      {dayNote ? (
        <button
          type="button"
          onClick={() => {
            if (!readOnly) setNoteOpen(true);
          }}
          className="mb-3 flex w-full items-start gap-2 rounded-xl bg-slate-200/80 px-3 py-2 text-left hover:bg-slate-300/70 active:bg-slate-300"
          aria-label="この日の備考を編集"
        >
          <span className="mt-0.5 shrink-0 rounded bg-slate-500 px-1.5 py-0.5 text-sm font-bold text-white">備考</span>
          <span className="min-w-0 flex-1 whitespace-pre-line break-words text-lg leading-snug text-slate-900">
            {dayNote}
          </span>
          {!readOnly && (
            <span aria-hidden="true" className="shrink-0 text-lg text-slate-500">
              ✎
            </span>
          )}
        </button>
      ) : readOnly ? null : (
        <button
          type="button"
          onClick={() => setNoteOpen(true)}
          className="mb-3 min-h-9 rounded-lg border border-dashed border-slate-400 bg-white px-3 text-sm font-bold text-slate-500 hover:bg-slate-50 active:bg-slate-100"
        >
          ＋ この日の備考
        </button>
      )}

      {!dayInfoSupported && (
        <p className="mb-3 rounded-xl bg-amber-100 px-4 py-2 text-base font-bold text-amber-900" role="status">
          {DAY_INFO_MISSING_MESSAGE}
        </p>
      )}

      {dayOffConflicts.length > 0 && (
        <div className="mb-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-2 text-lg text-amber-950" role="alert">
          <p className="font-bold">⚠ 休み希望の人が、ほかの予定にも割り当てられています</p>
          <ul className="mt-1 list-disc pl-6">
            {dayOffConflicts.map(({ member, places }) => (
              <li key={member.id}>
                <span className="font-bold">{member.name}</span>さん：{places.join("、")}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-base text-amber-900">割り当ては変更していません。必要に応じて担当者を直してください。</p>
        </div>
      )}

      {(error || returnError || emergencyError || dayInfoError) && (
        <p className="mb-4 rounded-xl bg-red-100 px-4 py-3 text-xl font-bold text-red-800" role="alert">
          {error ?? returnError ?? emergencyError ?? dayInfoError}
        </p>
      )}

      {loading && displaySchedules.length === 0 ? (
        <p className="py-10 text-center text-2xl text-slate-500">読み込み中…</p>
      ) : (
        <>
          {displaySchedules.length === 0 && !error && (
            <div className="mb-4 rounded-2xl border-2 border-dashed border-slate-300 bg-white px-6 py-10 text-center">
              <p className="text-2xl font-bold text-slate-600">この日の予定はまだありません</p>
              {!readOnly && (
                <p className="mt-2 text-xl text-slate-500">「＋ 事務所」「＋ 休み」「＋ その他」から登録できます</p>
              )}
            </div>
          )}

          {displaySchedules.length > 0 && (
            <div className="overflow-hidden rounded-2xl border-2 border-slate-500 bg-white shadow-sm">
              {displaySchedules.map((schedule) => {
                const isOff = schedule.entry_type === "off";
                const isVirtual = schedule.id.startsWith("virtual-off-");
                // 「休み」欄には、手動で登録した人に休み希望の人を重ねて表示する
                const rowMembers = membersOfSchedule(
                  isOff ? { member_ids: [...new Set([...schedule.member_ids, ...dayOffIds])] } : schedule,
                  memberById
                );
                return (
                <PlaceRow
                  key={schedule.id}
                  schedule={schedule}
                  members={rowMembers}
                  requestedIds={isOff ? dayOffSet : EMPTY_ID_SET}
                  dayOffPeriods={dayOffPeriods}
                  warnIds={isOff ? EMPTY_ID_SET : conflictIds}
                  readOnly={readOnly}
                  onOpen={() => {
                    if (readOnly) return;
                    if (isVirtual) openPlace("off");
                    else setDialog({ schedule, date });
                  }}
                  onAssign={() => {
                    if (readOnly) return;
                    if (isVirtual) setDayOffOpen(true);
                    else setAssigningId(schedule.id);
                  }}
                  onEditDayOff={isOff && !readOnly ? () => setDayOffOpen(true) : undefined}
                  returning={returningId === schedule.id}
                  returnDisabled={returningId !== null}
                  onToggleReturned={() => void toggleReturned(schedule)}
                  emergency={emergencyByScheduleId.get(schedule.id) ?? null}
                  memberById={memberById}
                  emergencyBusy={emergencyBusyId === schedule.id}
                  anyBusy={emergencyBusyId !== null}
                  onStartEmergency={() => void startEmergency(schedule)}
                  onOpenEmergency={(emergency) => setEmergencyEditId(emergency.id)}
                  onToggleEmergencyReturned={(emergency) => void toggleEmergencyReturned(emergency)}
                />
                );
              })}

              {unplacedMembers.length > 0 && (
                <div className={`${ROW_CLASS} bg-slate-50`}>
                  <div className={PLACE_GRID_CLASS}>
                    <div className={UNPLACED_LABEL_CELL_CLASS} aria-hidden="true" />
                    <div className={UNPLACED_MAGNET_CELL_CLASS}>
                      {unplacedMembers.map((member) => (
                        <NameMagnet key={member.id} member={member} size="sm" />
                      ))}
                    </div>
                  </div>
                  <div className={`${RETURN_CELL_CLASS} py-1`} />
                </div>
              )}
            </div>
          )}
        </>
      )}

      {dialog && (
        <ScheduleFormDialog
          target={dialog}
          members={members}
          loadedSchedules={schedules}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      )}

      {editingEmergency && editingEmergencySchedule && (
        <EmergencyDialog
          key={editingEmergency.id}
          emergency={editingEmergency}
          schedule={editingEmergencySchedule}
          members={members}
          onClose={closeEmergency}
          onChanged={handleEmergencyChanged}
        />
      )}

      {dayOffOpen && (
        <DayOffDialog
          date={date}
          memberIds={dayOffIds}
          periods={dayOffPeriods}
          members={members}
          onClose={closeDayOff}
          onChanged={handleDayInfoChanged}
        />
      )}
      {noteOpen && (
        <DayNoteDialog date={date} note={dayNote} onClose={closeNote} onChanged={handleDayInfoChanged} />
      )}

      {assigning && (
        <MemberAssignDialog
          schedule={assigning}
          members={members}
          daySchedules={daySchedules}
          onClose={closeAssign}
          onSaved={handleAssigned}
        />
      )}

      {scanOpen && (
        <PaperScanDialog
          onClose={closeScan}
          members={members}
          defaultYear={defaultYear}
          onRegister={handleOcrRegister}
          onSaved={() => void reload()}
          onCompleted={setScanDone}
        />
      )}
      {scanDone !== null && <ScanCompletedToast count={scanDone} onDismiss={dismissScanDone} />}
    </div>
  );
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();

type PlaceRowProps = {
  schedule: Schedule;
  members: ScheduleMember[];
  /** 休み希望の人（名前に「希望」の印を付ける） */
  requestedIds: ReadonlySet<string>;
  dayOffPeriods?: Record<string, string>;
  /** 休み希望なのにこの行にも割り当てられている人（警告の印を付ける） */
  warnIds: ReadonlySet<string>;
  /** 「休み」の行から、休み希望の編集を開く */
  onEditDayOff?: () => void;
  onOpen: () => void;
  /** 担当者の割り当て・変更・解除を開く */
  onAssign: () => void;
  /** この行の帰社状態を保存中 */
  returning: boolean;
  /** どれかの行で帰社状態を保存中（連打防止） */
  returnDisabled: boolean;
  onToggleReturned: () => void;
  /** この予定の突発対応（無ければ null） */
  emergency: ScheduleEmergency | null;
  memberById: Map<string, ScheduleMember>;
  /** この予定の突発対応を保存中 */
  emergencyBusy: boolean;
  /** どこかの突発対応を保存中（連打防止） */
  anyBusy: boolean;
  onStartEmergency: () => void;
  onOpenEmergency: (emergency: ScheduleEmergency) => void;
  onToggleEmergencyReturned: (emergency: ScheduleEmergency) => void;
  readOnly?: boolean;
};

/** ホワイトボードの1行：左に行き先、中央に名前マグネット、右端に帰社欄 */
const PlaceRow = memo(function PlaceRow({
  schedule,
  members,
  requestedIds,
  dayOffPeriods = {},
  warnIds,
  onEditDayOff,
  onOpen,
  onAssign,
  returning,
  returnDisabled,
  onToggleReturned,
  emergency,
  memberById,
  emergencyBusy,
  anyBusy,
  onStartEmergency,
  onOpenEmergency,
  onToggleEmergencyReturned,
  readOnly = false,
}: PlaceRowProps) {
  const isVisit = schedule.entry_type === "visit";
  const hasEmergency = isVisit && emergency !== null;
  // 突発対応がある間は、突発対応先からの帰社が、この予定の帰社状態（2か所に書き写さない）
  const returnedAt = hasEmergency ? emergency.returned_at : schedule.returned_at;
  const returned = isVisit && returnedAt !== null;
  const requester = scheduleRequesterNote(schedule);
  const timeRange = formatTimeRange(schedule.start_time, schedule.end_time);
  const dual =
    isVisit && Boolean(schedule.equipment_name_2 && schedule.equipment_name_2.trim());
  const details = dual
    ? []
    : [timeRange, schedule.equipment_name, schedule.inspection_type].filter(Boolean);

  return (
    <div className="border-b-2 border-slate-300 last:border-b-0">
      <div
        className={`${ROW_GRID_CLASS} ${
          returned ? "bg-emerald-50 ring-inset ring-2 ring-emerald-400" : isVisit ? "" : ""
        }`}
      >
        <div className={PLACE_GRID_CLASS}>
          <button
            type="button"
            onClick={readOnly ? undefined : onOpen}
            disabled={readOnly}
            className={`relative ${LABEL_CELL_CLASS} text-left hover:brightness-95 active:brightness-90 ${
              returned
                ? "border-r-emerald-600 bg-emerald-100"
                : isVisit
                  ? visitLabelClass(schedule, false)
                  : LABEL_CELL_COLORS[schedule.entry_type]
            }`}
          >
            {dual && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-1 left-1 right-0 translate-x-1.5 overflow-hidden rounded-md border border-sky-400 bg-sky-200 sm:translate-x-2"
                style={{ zIndex: 0 }}
              >
                <span className="flex h-[18px] items-center justify-center px-1 text-center text-xs font-bold leading-none text-sky-950 sm:h-5 sm:text-sm md:h-[22px] md:text-base">
                  1日2台
                </span>
              </span>
            )}
            {schedule.case_owner && (
              <span
                className={`absolute right-1 z-10 ${dual ? "top-6 sm:top-7 md:top-8" : "top-1"}`}
              >
                <CaseOwnerStamp name={schedule.case_owner} size="lg" />
              </span>
            )}
            <span
              className={`relative z-[1] flex min-w-0 flex-col ${
                dual ? "pt-[18px] sm:pt-5 md:pt-[22px]" : ""
              }`}
            >
            {isVisit ? (
              <>
                <span className={`break-words text-xl font-bold leading-snug text-slate-900 sm:text-2xl md:text-3xl ${schedule.case_owner ? "pr-16" : ""}`}>
                  {schedule.is_tentative && (
                    <span className="mr-1 inline-block rounded border border-orange-400 bg-amber-100 px-1.5 py-0.5 align-middle text-sm font-bold text-orange-800 sm:text-base">
                      仮
                    </span>
                  )}
                  {scheduleTitle(schedule)}
                </span>
                {seriesLabel(schedule) && (
                  <span
                    className="mt-1 inline-flex items-center text-sm font-bold text-slate-700 sm:text-base"
                    style={{
                      borderLeft: `6px solid ${seriesAccent(schedule.series_id) ?? "#94a3b8"}`,
                      paddingLeft: 8,
                    }}
                  >
                    {seriesLabel(schedule)}
                  </span>
                )}
                {requester && (
                  <span className="mt-1 break-words text-sm leading-snug text-slate-600 sm:text-base">
                    依頼者：{requester}
                  </span>
                )}
                {dual && (
                  <span className="mt-1.5 space-y-0.5 break-words text-sm leading-snug text-slate-700 sm:text-base">
                    <span className="block">
                      1台目：
                      {[schedule.equipment_name, schedule.inspection_type].filter(Boolean).join("　") || "—"}
                    </span>
                    <span className="block">
                      2台目：
                      {[schedule.equipment_name_2, schedule.inspection_type_2].filter(Boolean).join("　") || "—"}
                    </span>
                    {timeRange && <span className="block">{timeRange}</span>}
                  </span>
                )}
              </>
            ) : (
              <span
                className={`self-start rounded-lg px-3 py-1.5 text-xl font-bold text-white sm:text-2xl md:text-3xl ${
                  PLACE_CHIP_COLORS[schedule.entry_type]
                } ${schedule.case_owner ? "mr-16" : ""}`}
              >
                  {schedule.is_tentative && (
                    <span className="mr-1 inline-block rounded border border-orange-400 bg-amber-100 px-1.5 py-0.5 align-middle text-sm font-bold text-orange-800">
                      仮
                    </span>
                  )}
                {scheduleTitle(schedule)}
              </span>
            )}
            {!isVisit && seriesLabel(schedule) && (
              <span
                className="mt-1 inline-flex items-center text-sm font-bold text-slate-700 sm:text-base"
                style={{
                  borderLeft: `6px solid ${seriesAccent(schedule.series_id) ?? "#94a3b8"}`,
                  paddingLeft: 8,
                }}
              >
                {seriesLabel(schedule)}
              </span>
            )}
            {details.length > 0 && (
              <span className="mt-1.5 break-words text-sm leading-snug text-slate-600 sm:text-base">
                {details.join("　")}
              </span>
            )}
            </span>
          </button>
          <button
            type="button"
            onClick={readOnly ? undefined : onAssign}
            disabled={readOnly}
            className={`${MAGNET_CELL_CLASS} text-left hover:bg-yellow-50 active:bg-yellow-100`}
          >
            {members.length > 0 ? (
              members.map((member) => (
                <NameMagnet
                  key={member.id}
                  member={member}
                  holidayRequest={requestedIds.has(member.id)}
                  periodLabel={
                    requestedIds.has(member.id) ? dayOffPeriodBadge(dayOffPeriods[member.id]) : null
                  }
                  badge={
                    requestedIds.has(member.id)
                      ? { label: "希望", tone: "request" }
                      : warnIds.has(member.id)
                        ? { label: "⚠休み希望", tone: "warn" }
                        : undefined
                  }
                />
              ))
            ) : (
              <span className="text-xl text-slate-500">担当者が決まっていません</span>
            )}
            {!readOnly && (
            <span
              className={`rounded-full border-2 border-dashed px-3 py-1 text-base font-bold ${
                members.length > 0
                  ? "border-slate-300 text-slate-500"
                  : "border-emerald-600 bg-white text-emerald-800"
              }`}
            >
              {members.length > 0 ? "変更" : "＋ 担当者を割り当てる"}
            </span>
            )}
            {schedule.notes && (
              <span className="w-full break-words text-base text-slate-600">メモ：{schedule.notes}</span>
            )}
          </button>
        </div>
        <div className={`${RETURN_CELL_CLASS} ${isVisit ? "flex-col gap-1 py-1.5" : ""}`}>
          {readOnly ? (
            isVisit ? (
              <span className="text-center text-base font-bold text-slate-700">
                {returned ? "帰社済" : hasEmergency ? "突発" : ""}
              </span>
            ) : null
          ) : hasEmergency ? (
            <button
              type="button"
              onClick={() => onOpenEmergency(emergency)}
              aria-label="突発対応の内容を開く"
              className={`flex min-h-[4.5rem] w-full flex-col items-center justify-center rounded-xl border-2 px-1 py-2 font-bold leading-tight ${
                returned
                  ? "border-emerald-800 bg-emerald-600 text-white hover:bg-emerald-700"
                  : "border-orange-700 bg-orange-500 text-white shadow-inner hover:bg-orange-600"
              }`}
            >
              <span className="text-2xl">突発</span>
              <span className="mt-0.5 text-sm font-bold">
                {returned && returnedAt
                  ? `✓ 帰社済 ${returnedTimeFormatter.format(new Date(returnedAt))}`
                  : "対応中"}
              </span>
            </button>
          ) : (
            isVisit && (
              <>
                <button
                  type="button"
                  onClick={onToggleReturned}
                  disabled={returnDisabled}
                  aria-pressed={returned}
                  className={`flex min-h-[4.5rem] w-full flex-col items-center justify-center rounded-xl border-2 px-1 py-2 font-bold leading-tight disabled:cursor-wait ${
                    returned
                      ? "border-emerald-800 bg-emerald-600 text-white hover:bg-emerald-700"
                      : "border-emerald-600 bg-white text-emerald-800 hover:bg-emerald-50"
                  } ${returnDisabled && !returning ? "opacity-60" : ""}`}
                >
                  {returning ? (
                    <span className="text-lg">保存中…</span>
                  ) : returned ? (
                    <>
                      <span className="text-lg sm:text-xl">✓ 帰社済</span>
                      {schedule.returned_at && (
                        <span className="mt-1 text-base font-bold tracking-wide">
                          {returnedTimeFormatter.format(new Date(schedule.returned_at))}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-xl">帰社</span>
                  )}
                </button>
                {!returned && (
                  <button
                    type="button"
                    onClick={onStartEmergency}
                    disabled={anyBusy || returnDisabled}
                    className="flex h-6 w-full items-center justify-center rounded-md border-2 border-orange-500 bg-white text-sm font-bold leading-none text-orange-600 hover:bg-orange-50 active:bg-orange-100 disabled:cursor-wait disabled:opacity-60"
                  >
                    {emergencyBusy ? "…" : "突発"}
                  </button>
                )}
              </>
            )
          )}
          {!isVisit && onEditDayOff && (
            <button
              type="button"
              onClick={onEditDayOff}
              className="flex min-h-12 w-full flex-col items-center justify-center rounded-xl border-2 border-red-300 bg-white px-1 text-sm font-bold leading-tight text-red-700 hover:bg-red-50 active:bg-red-100"
            >
              <span>休み希望</span>
              <span>✎ 編集</span>
            </button>
          )}
        </div>
      </div>
      {hasEmergency && (
        <EmergencyStrip
          emergency={emergency}
          scheduleMemberIds={schedule.member_ids}
          memberById={memberById}
          busy={emergencyBusy}
          disabled={anyBusy}
          readOnly={readOnly}
          onOpen={() => {
            if (!readOnly) onOpenEmergency(emergency);
          }}
          onToggleReturned={() => {
            if (!readOnly) onToggleEmergencyReturned(emergency);
          }}
        />
      )}
    </div>
  );
});

type EmergencyStripProps = {
  emergency: ScheduleEmergency;
  /** 元の予定の担当者（違うときだけ、突発対応の担当者を表示する） */
  scheduleMemberIds: string[];
  memberById: Map<string, ScheduleMember>;
  busy: boolean;
  disabled: boolean;
  onOpen: () => void;
  onToggleReturned: () => void;
  readOnly?: boolean;
};

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** 元の予定の直下に出る、突発対応の細い帯（突発対応先・作業内容・変更・帰社を横一列） */
function EmergencyStrip({
  emergency,
  scheduleMemberIds,
  memberById,
  busy,
  disabled,
  onOpen,
  onToggleReturned,
  readOnly = false,
}: EmergencyStripProps) {
  const returned = emergency.returned_at !== null;
  const place = emergency.site_name.trim() || emergency.customer_name.trim();
  const work = [emergency.equipment_name, emergency.inspection_type].filter(Boolean).join("　");
  const differentMembers = !sameIds(emergency.member_ids, scheduleMemberIds);
  const names = membersOfSchedule(emergency, memberById)
    .map((m) => m.name)
    .join("・");

  return (
    <div
      className={`flex min-h-8 items-center gap-1.5 border-t-2 border-orange-300 px-2 py-0.5 sm:gap-2 sm:px-4 ${
        returned ? "bg-emerald-50" : "bg-orange-100"
      }`}
    >
      <span className="shrink-0 rounded bg-orange-500 px-1.5 py-0.5 text-sm font-bold leading-none text-white">
        突発
      </span>
      <button
        type="button"
        onClick={readOnly ? undefined : onOpen}
        disabled={readOnly}
        className={`min-w-0 flex-[3] truncate text-left text-base font-bold leading-tight sm:text-lg ${
          place ? "text-slate-900" : "text-orange-700"
        }`}
        title={place || undefined}
      >
        {place || (readOnly ? "突発対応先は未入力です" : "突発対応先を入力")}
      </button>
      <span className="min-w-0 flex-[2] truncate text-sm leading-tight text-slate-700 sm:text-base" title={work || undefined}>
        {work}
      </span>
      {differentMembers && (
        <span
          className="max-w-[24%] shrink-0 truncate rounded bg-white px-1.5 py-0.5 text-sm font-bold leading-tight text-orange-900 ring-1 ring-orange-300 sm:max-w-[28%]"
          title={names ? `担当：${names}` : "担当者なし"}
        >
          <span className="hidden sm:inline">担当：</span>
          {names || "未定"}
        </span>
      )}
      {!readOnly && (
      <button
        type="button"
        onClick={onOpen}
        className="h-6 shrink-0 rounded-md border-2 border-orange-500 bg-white px-2 text-sm font-bold leading-none text-orange-700 hover:bg-orange-50 active:bg-orange-100"
      >
        変更
      </button>
      )}
      {!readOnly && (
      <button
        type="button"
        onClick={onToggleReturned}
        disabled={disabled}
        aria-pressed={returned}
        className={`h-6 shrink-0 rounded-md border-2 px-2 text-sm font-bold leading-none disabled:cursor-wait ${
          returned
            ? "border-emerald-800 bg-emerald-600 text-white hover:bg-emerald-700"
            : "border-emerald-600 bg-white text-emerald-800 hover:bg-emerald-50"
        } ${disabled && !busy ? "opacity-60" : ""}`}
      >
        {busy ? "保存中…" : returned ? `✓ 帰社済 ${returnedTimeFormatter.format(new Date(emergency.returned_at as string))}` : "帰社"}
      </button>
      )}
    </div>
  );
}
