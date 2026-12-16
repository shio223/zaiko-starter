"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { DayNoteDialog } from "@/components/schedule/DayNoteDialog";
import { DayOffDialog } from "@/components/schedule/DayOffDialog";
import { EmergencyBeginDialog } from "@/components/schedule/EmergencyBeginDialog";
import { EmergencyDialog } from "@/components/schedule/EmergencyDialog";
import { ReturnEditDialog } from "@/components/schedule/ReturnEditDialog";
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
} from "@/lib/supabase/schedule-emergencies";
import {
  compareEmergenciesByReceivedAsc,
  emergencyReceivedLabel,
  isEmergencyBoardExtra,
  isEmergencyCarryOver,
  scheduleWithEmergencyOverlay,
  synthesizeScheduleForCarryOver,
} from "@/lib/schedule/emergency-display";
import {
  getEquipmentUnits,
  multiEquipmentLabel,
} from "@/lib/schedule/equipment-units";
import {
  emergencyResponseStatus,
  emergencyResponseStatusLabel,
  isEmergencyReturned,
} from "@/lib/schedule/emergency-status";
import { DAY_INFO_MISSING_MESSAGE } from "@/lib/supabase/schedule-day-info";
import { setScheduleFactoryWork, setScheduleReturned } from "@/lib/supabase/schedules";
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

/**
 * 1行 = 行き先＋担当者 | 帰社欄。
 * スマホは帰社列を狭くし、minmax(0,…) で文字拡大時も列が押し広がらないようにする。
 * 閲覧専用は帰社状況を右端に表示のみ（操作ボタンは出さない）。目安 44% / 38% / 18%。
 */
const ROW_GRID_CLASS =
  "grid w-full grid-cols-[minmax(0,1fr)_4.25rem] sm:grid-cols-[minmax(0,1fr)_6.5rem] md:grid-cols-[minmax(0,1fr)_8.5rem]";
/** 全体の約18%を帰社状況。内側の会社・担当は 44:38 ≈ 53.7:46.3 */
const ROW_GRID_READONLY_CLASS =
  "grid w-full grid-cols-[minmax(0,1fr)_18%] sm:grid-cols-[minmax(0,1fr)_minmax(5.5rem,14%)] md:grid-cols-[minmax(0,1fr)_minmax(6.5rem,12%)]";
const PLACE_GRID_CLASS =
  "grid w-full min-w-0 grid-cols-[minmax(0,38%)_minmax(0,1fr)] sm:grid-cols-[clamp(6.5rem,calc((100%_+_6.5rem)*0.28),26rem)_minmax(0,1fr)] md:grid-cols-[clamp(6.5rem,calc((100%_+_8.5rem)*0.28),26rem)_minmax(0,1fr)]";
const PLACE_GRID_READONLY_CLASS =
  "grid w-full min-w-0 grid-cols-[minmax(0,53.7%)_minmax(0,46.3%)] sm:grid-cols-[minmax(0,48%)_minmax(0,1fr)] md:grid-cols-[clamp(8rem,36%,26rem)_minmax(0,1fr)]";
const RETURN_CELL_CLASS =
  "flex min-w-0 items-center justify-center border-l border-slate-300 p-0.5 sm:border-l-2 sm:p-2";
const RETURN_ERROR_MESSAGE = "帰社状態を更新できませんでした。もう一度お試しください。";
const NAV_BUTTON_CLASS_TODAY =
  "min-h-8 shrink-0 whitespace-nowrap rounded-md border-2 border-slate-300 bg-white px-1.5 text-[11px] font-bold text-slate-800 hover:bg-slate-50 active:bg-slate-100 sm:min-h-12 sm:rounded-xl sm:px-3 sm:text-lg md:min-h-14 md:px-4 md:text-xl";
const ADD_BTN_CLASS =
  "min-h-8 min-w-0 flex-1 whitespace-nowrap rounded-md border-2 px-1 text-[10px] font-bold leading-tight sm:min-h-12 sm:rounded-xl sm:px-3 sm:text-lg md:min-h-16 md:px-4 md:text-xl";

const returnedTimeFormatter = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
});
const LABEL_CELL_CLASS =
  "flex min-w-0 flex-col justify-center overflow-hidden border-r-2 border-slate-500 px-1.5 py-1.5 sm:border-r-4 sm:px-3 sm:py-4 md:px-5";
const MAGNET_CELL_CLASS =
  "flex min-h-12 min-w-0 flex-wrap content-center items-center gap-1 overflow-hidden px-1 py-1 sm:min-h-28 sm:gap-2 sm:px-3 sm:py-3 md:gap-2.5 md:px-5";
/** 未配置者行用（ラベルなし・コンパクト） */
const UNPLACED_LABEL_CELL_CLASS =
  "min-w-0 border-r-2 border-slate-400 bg-slate-100 px-1.5 py-1 sm:border-r-4 sm:px-3 sm:py-1.5 md:px-5";
const UNPLACED_MAGNET_CELL_CLASS =
  "flex min-h-0 min-w-0 flex-wrap content-center items-center gap-1 px-1 py-1 sm:gap-1.5 sm:px-3 sm:py-1.5 md:gap-2 md:px-5";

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
    equipment_units: [],
    start_time: null,
    end_time: null,
    notes: "",
    red_note: "",
    source_type: "manual",
    source_id: null,
    returned_at: null,
    is_factory_work: false,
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
  /** 事務所の常時表示のみ「今日」固定＋日付跨ぎで自動更新。閲覧専用端末は日付選択可 */
  const officeAlwaysOn = display.alwaysOn && !display.lockedDisplay;

  useEffect(() => {
    if (!officeAlwaysOn) return;
    setClockDate(todayDateKey());
    const timer = window.setInterval(() => {
      const next = todayDateKey();
      setClockDate((current) => (current === next ? current : next));
    }, 30000);
    return () => window.clearInterval(timer);
  }, [officeAlwaysOn]);

  const applyHeldDate = useCallback(
    (next: string) => {
      setHeldDate(next);
      rememberScheduleDate(next);
      const params = new URLSearchParams();
      if (display.lockedDisplay || display.alwaysOn) {
        params.set("display", "always");
      }
      if (next !== todayDateKey()) {
        params.set("date", next);
      }
      const qs = params.toString();
      const url = qs ? `/schedule?${qs}` : "/schedule";
      if (`${window.location.pathname}${window.location.search}` !== url) {
        window.history.replaceState(null, "", url);
      }
    },
    [display.alwaysOn, display.lockedDisplay]
  );

  useLayoutEffect(() => {
    if (officeAlwaysOn) return;
    if (isValidDateKey(paramDate)) {
      setHeldDate(paramDate);
      rememberScheduleDate(paramDate);
      return;
    }
    const remembered = readRememberedScheduleDate();
    const next = remembered ?? todayDateKey();
    applyHeldDate(next);
  }, [paramDate, officeAlwaysOn, applyHeldDate]);

  useEffect(() => {
    const syncJapanDay = () => {
      const nextToday = todayDateKey();
      if (japanDayRef.current === nextToday) return;
      japanDayRef.current = nextToday;
      setClockDate(nextToday);
      // 事務所常時表示: 今日表示中なら翌日へ。閲覧専用は選択日を維持。通常端末は今日へ戻す。
      if (officeAlwaysOn) {
        return;
      }
      if (display.lockedDisplay) {
        return;
      }
      applyHeldDate(nextToday);
    };
    const timer = window.setInterval(syncJapanDay, 30000);
    document.addEventListener("visibilitychange", syncJapanDay);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncJapanDay);
    };
  }, [applyHeldDate, display.lockedDisplay, officeAlwaysOn]);

  const date = officeAlwaysOn
    ? clockDate
    : heldDate ?? (isValidDateKey(paramDate) ? paramDate : today);
  const isToday = date === todayDateKey();
  const readOnly = display.readOnly;
  /** 閲覧専用・常時表示でも日付ナビを出す（事務所常時表示は今日固定のため出さない） */
  const showDateNav = !officeAlwaysOn;

  const { members, memberById, schedules, loading, error, stale, cacheFetchedAt, reload } =
    useScheduleData(date, date);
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
  /** 未対応突発の対応開始（担当者選択） */
  const [emergencyBeginId, setEmergencyBeginId] = useState<string | null>(null);
  /** ＋その他→突発：保存前の入力画面（DB 未作成） */
  const [emergencyDraftOpen, setEmergencyDraftOpen] = useState(false);
  /** 帰社済みの時刻編集（通常帰社 or 突発帰社） */
  const [returnEdit, setReturnEdit] = useState<
    | { kind: "schedule"; schedule: Schedule }
    | { kind: "emergency"; emergency: ScheduleEmergency; scheduleDate: string }
    | null
  >(null);
  const [returnEditBusy, setReturnEditBusy] = useState(false);
  const [returnEditError, setReturnEditError] = useState<string | null>(null);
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
    linkedSchedules,
    supported: emergencySupported,
    error: emergencyError,
    reload: reloadEmergencies,
  } = useScheduleEmergencies(visitIds, { carryOverBefore: date });
  const emergencyByScheduleId = useMemo(
    () => new Map(emergencies.map((e) => [e.schedule_id, e])),
    [emergencies]
  );
  const linkedScheduleById = useMemo(
    () => new Map(linkedSchedules.map((s) => [s.id, s])),
    [linkedSchedules]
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
    const emergencyMemberIds = emergencies.flatMap((e) => e.member_ids);
    const placed = new Set([
      ...daySchedules.flatMap((s) => s.member_ids),
      ...emergencyMemberIds,
      ...fullDayOffIds,
    ]);
    return members
      .filter(
        (m) =>
          m.is_active &&
          !placed.has(m.id) &&
          !isOfficeStaffMemberName(m.name)
      )
      .sort(compareMembers);
  }, [daySchedules, dayOffIds, dayOffPeriods, members, emergencies]);

  /**
   * 表示する行。休み希望者は「休み」欄に重ねて表示する（予定には書き込まない）。
   * 手動で登録した「休み」の札があればその行に、無ければ休み希望だけの行を作る。
   */
  const hasManualOff = daySchedules.some((s) => s.entry_type === "off");
  const baseDisplaySchedules = useMemo(() => {
    if (dayOffIds.length === 0 || hasManualOff) {
      return daySchedules;
    }
    return [...daySchedules, virtualOffSchedule(date, dayOffIds)].sort(compareSchedulesForDisplay);
  }, [daySchedules, dayOffIds, hasManualOff, date]);

  /**
   * 当日予定に無い突発を一番下へ（重複なし・受付日時が古い順）:
   * 未対応の繰り越し + 表示日に開始／帰社した記録
   */
  const extraEmergencyRows = useMemo(() => {
    const onBoard = new Set(baseDisplaySchedules.map((s) => s.id));
    return emergencies
      .filter((e) => isEmergencyBoardExtra(e, date) && !onBoard.has(e.schedule_id))
      .sort(compareEmergenciesByReceivedAsc)
      .map((e) => {
        const link = linkedScheduleById.get(e.schedule_id) ?? null;
        return {
          schedule: synthesizeScheduleForCarryOver(e, date, link),
          emergency: e,
          carryOver: isEmergencyCarryOver(e, date),
        };
      });
  }, [emergencies, baseDisplaySchedules, date, linkedScheduleById]);

  const displaySchedules = useMemo(() => {
    if (extraEmergencyRows.length === 0) return baseDisplaySchedules;
    return [...baseDisplaySchedules, ...extraEmergencyRows.map((r) => r.schedule)];
  }, [baseDisplaySchedules, extraEmergencyRows]);

  const carryOverScheduleIds = useMemo(
    () =>
      new Set(extraEmergencyRows.filter((r) => r.carryOver).map((r) => r.schedule.id)),
    [extraEmergencyRows]
  );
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

  /** 未帰社→現在時刻で帰社。帰社済み→時刻編集ダイアログ */
  const handleReturnClick = (schedule: Schedule) => {
    if (readOnly || returningId) return;
    if (schedule.returned_at) {
      setReturnEditError(null);
      setReturnEdit({ kind: "schedule", schedule });
      return;
    }
    void markReturnedNow(schedule);
  };

  const markReturnedNow = async (schedule: Schedule) => {
    if (returningId) return;
    setReturningId(schedule.id);
    setReturnError(null);
    try {
      await setScheduleReturned(schedule.id, true);
      await reload({ silent: true });
    } catch (err) {
      console.error("[TodayBoard] set_schedule_returned failed", err);
      setReturnError(RETURN_ERROR_MESSAGE);
    } finally {
      setReturningId(null);
    }
  };

  const saveReturnEdit = async (returnedAtIso: string) => {
    if (!returnEdit || returnEditBusy) return;
    setReturnEditBusy(true);
    setReturnEditError(null);
    try {
      if (returnEdit.kind === "schedule") {
        await setScheduleReturned(returnEdit.schedule.id, true, returnedAtIso);
        await reload({ silent: true });
      } else {
        await setScheduleEmergencyReturned(returnEdit.emergency.id, true, returnedAtIso);
        await reloadAll();
      }
      setReturnEdit(null);
    } catch (err) {
      console.error("[TodayBoard] save return time failed", err);
      setReturnEditError(err instanceof Error ? err.message : RETURN_ERROR_MESSAGE);
    } finally {
      setReturnEditBusy(false);
    }
  };

  const clearReturnEdit = async () => {
    if (!returnEdit || returnEditBusy) return;
    setReturnEditBusy(true);
    setReturnEditError(null);
    try {
      if (returnEdit.kind === "schedule") {
        await setScheduleReturned(returnEdit.schedule.id, false);
        await reload({ silent: true });
      } else {
        await setScheduleEmergencyReturned(returnEdit.emergency.id, false);
        await reloadAll();
      }
      setReturnEdit(null);
    } catch (err) {
      console.error("[TodayBoard] clear return failed", err);
      setReturnEditError(err instanceof Error ? err.message : RETURN_ERROR_MESSAGE);
    } finally {
      setReturnEditBusy(false);
    }
  };

  /** 工場作業にする / 外す。帰社とは同時にならない */
  const handleFactoryClick = async (schedule: Schedule) => {
    if (readOnly || returningId) return;
    setReturningId(schedule.id);
    setReturnError(null);
    try {
      await setScheduleFactoryWork(schedule.id, !schedule.is_factory_work);
      await reload({ silent: true });
    } catch (err) {
      console.error("[TodayBoard] factory work failed", err);
      setReturnError(err instanceof Error ? err.message : "工場作業を更新できませんでした。もう一度お試しください。");
    } finally {
      setReturningId(null);
    }
  };

  /** 「その他」→突発：入力画面のみ開く（保存するまで DB に書かない） */
  const openStandaloneEmergencyDraft = () => {
    if (!emergencySupported) {
      setReturnError(EMERGENCY_MISSING_MESSAGE);
      return;
    }
    setOtherMenuOpen(false);
    setReturnError(null);
    setEmergencyDraftOpen(true);
  };

  /** 突発：未帰社→現在時刻。帰社済み→時刻編集 */
  const handleEmergencyReturnClick = (emergency: ScheduleEmergency) => {
    if (readOnly || emergencyLockRef.current) return;
    if (isEmergencyReturned(emergency)) {
      const parent = daySchedules.find((s) => s.id === emergency.schedule_id);
      setReturnEditError(null);
      setReturnEdit({
        kind: "emergency",
        emergency,
        scheduleDate: parent?.schedule_date ?? date,
      });
      return;
    }
    void markEmergencyReturnedNow(emergency);
  };

  const markEmergencyReturnedNow = async (emergency: ScheduleEmergency) => {
    if (emergencyLockRef.current) return;
    emergencyLockRef.current = true;
    setEmergencyBusyId(emergency.schedule_id);
    setReturnError(null);
    try {
      await setScheduleEmergencyReturned(emergency.id, true);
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
    ? (daySchedules.find((s) => s.id === editingEmergency.schedule_id) ??
        linkedScheduleById.get(editingEmergency.schedule_id) ??
        displaySchedules.find((s) => s.id === editingEmergency.schedule_id) ??
        null)
    : null;
  const beginningEmergency = emergencies.find((e) => e.id === emergencyBeginId) ?? null;
  const closeEmergency = useCallback(() => setEmergencyEditId(null), []);
  const closeEmergencyBegin = useCallback(() => setEmergencyBeginId(null), []);
  const closeEmergencyDraft = useCallback(() => setEmergencyDraftOpen(false), []);
  const handleEmergencyChanged = useCallback(() => {
    setEmergencyEditId(null);
    setEmergencyBeginId(null);
    setEmergencyDraftOpen(false);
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
    void reload({ silent: true });
  }, [reload]);

  const closeDialog = useCallback(() => setDialog(null), []);
  const closeScan = useCallback(() => setScanOpen(false), []);
  /** 紙スキャンで全件登録して閉じたときの件数（完了表示用） */
  const [scanDone, setScanDone] = useState<number | null>(null);
  const dismissScanDone = useCallback(() => setScanDone(null), []);
  const handleSaved = useCallback(() => {
    setDialog(null);
    void reload({ silent: true });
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
      <div className="mb-2 flex flex-col gap-1.5 sm:mb-4 sm:gap-3">
        {showDateNav && (
        <div className="flex w-full flex-nowrap items-center gap-0.5 sm:gap-2">
          <button
            type="button"
            onClick={() => goToDate(addDays(date, -1))}
            className={NAV_BUTTON_CLASS_TODAY}
          >
            ◀ 前
          </button>
          <label className="relative flex min-w-0 flex-1 cursor-pointer items-baseline justify-center gap-1 sm:gap-3">
            <h1
              className={`truncate text-base font-bold leading-tight sm:text-3xl md:text-4xl ${weekdayTextClass(date)}`}
            >
              {formatMonthDayWithWeekday(date)}
            </h1>
            {isToday && (
              <span className="shrink-0 rounded bg-yellow-300 px-1.5 py-0.5 text-[10px] font-bold text-yellow-950 sm:rounded-lg sm:px-3 sm:py-1 sm:text-xl">
                今日
              </span>
            )}
            <input
              type="date"
              value={date}
              aria-label="日付を選ぶ"
              onChange={(event) => {
                const next = event.target.value;
                if (isValidDateKey(next)) goToDate(next);
              }}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </label>
          <button
            type="button"
            onClick={() => goToDate(addDays(date, 1))}
            className={NAV_BUTTON_CLASS_TODAY}
          >
            次 ▶
          </button>
          {!isToday && (
            <button type="button" onClick={() => goToDate(today)} className={NAV_BUTTON_CLASS_TODAY}>
              {display.lockedDisplay ? "今日に戻る" : "今日"}
            </button>
          )}
        </div>
        )}

        {!showDateNav && (
          <div className="flex min-w-0 items-baseline justify-center gap-2">
            <h1 className={`text-2xl font-bold sm:text-4xl ${weekdayTextClass(date)}`}>
              {formatMonthDayWithWeekday(date)}
            </h1>
            <span className="rounded-lg bg-yellow-300 px-3 py-1 text-lg font-bold text-yellow-950 sm:text-xl">
              今日
            </span>
          </div>
        )}

        {!readOnly && (
        <div className="flex w-full flex-nowrap items-stretch gap-0.5 sm:flex-wrap sm:gap-2">
          <button
            type="button"
            onClick={() => openPlace("office")}
            className={`${ADD_BTN_CLASS} border-emerald-600 bg-white text-emerald-800 hover:bg-emerald-50`}
          >
            ＋事務所
          </button>
          <button
            type="button"
            onClick={() => openPlace("off")}
            className={`${ADD_BTN_CLASS} border-slate-500 bg-white text-slate-700 hover:bg-slate-50`}
          >
            ＋休み
          </button>
          <div className="relative min-w-0 flex-1">
            <button
              type="button"
              aria-expanded={otherMenuOpen}
              aria-haspopup="menu"
              onClick={() => setOtherMenuOpen((open) => !open)}
              className={`${ADD_BTN_CLASS} w-full border-amber-500 bg-amber-50 text-amber-900 hover:bg-amber-100`}
            >
              ＋その他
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
                  onClick={() => openStandaloneEmergencyDraft()}
                  className="flex min-h-12 w-full items-center rounded-lg bg-rose-50 px-3 text-left text-lg font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                >
                  突発
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setNoteOpen(true)}
            className={`${ADD_BTN_CLASS} border-dashed border-slate-400 bg-white text-slate-500 hover:bg-slate-50`}
          >
            ＋備考
          </button>
        </div>
        )}
      </div>

      {stale && (
        <p className="mb-2 rounded-lg bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-950 sm:mb-3 sm:rounded-xl sm:px-4 sm:py-2 sm:text-base" role="status">
          最新の確認に失敗しました。最終更新{" "}
          {cacheFetchedAt
            ? new Intl.DateTimeFormat("ja-JP", {
                timeZone: "Asia/Tokyo",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              }).format(new Date(cacheFetchedAt))
            : "—"}
          の内容を表示中です。
        </p>
      )}

      {/* この日の共通備考（月間予定で登録。ここからも編集できる） */}
      {dayNote ? (
        <button
          type="button"
          onClick={() => {
            if (!readOnly) setNoteOpen(true);
          }}
          className="mb-2 flex w-full items-start gap-1.5 rounded-lg bg-slate-200/80 px-2 py-1.5 text-left hover:bg-slate-300/70 active:bg-slate-300 sm:mb-3 sm:gap-2 sm:rounded-xl sm:px-3 sm:py-2"
          aria-label="この日の備考を編集"
        >
          <span className="mt-0.5 shrink-0 rounded bg-slate-500 px-1 py-0.5 text-[10px] font-bold text-white sm:px-1.5 sm:text-sm">備考</span>
          <span className="min-w-0 flex-1 whitespace-pre-line break-words text-sm leading-snug text-slate-900 sm:text-lg">
            {dayNote}
          </span>
          {!readOnly && (
            <span aria-hidden="true" className="shrink-0 text-sm text-slate-500 sm:text-lg">
              ✎
            </span>
          )}
        </button>
      ) : null}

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
                const emergency = emergencyByScheduleId.get(schedule.id) ?? null;
                const isCarryOver = carryOverScheduleIds.has(schedule.id);
                const displaySchedule =
                  emergency && schedule.entry_type === "visit"
                    ? scheduleWithEmergencyOverlay(schedule, emergency)
                    : schedule;
                // 「休み」欄には、手動で登録した人に休み希望の人を重ねて表示する
                const rowMembers = membersOfSchedule(
                  isOff
                    ? { member_ids: [...new Set([...schedule.member_ids, ...dayOffIds])] }
                    : displaySchedule,
                  memberById
                );
                return (
                <PlaceRow
                  key={schedule.id}
                  schedule={displaySchedule}
                  members={rowMembers}
                  requestedIds={isOff ? dayOffSet : EMPTY_ID_SET}
                  dayOffPeriods={dayOffPeriods}
                  warnIds={isOff ? EMPTY_ID_SET : conflictIds}
                  readOnly={readOnly}
                  compactView={display.lockedDisplay}
                  onOpen={() => {
                    if (isVirtual) {
                      if (!readOnly) openPlace("off");
                      return;
                    }
                    if (emergency) {
                      if (!readOnly) setEmergencyEditId(emergency.id);
                      return;
                    }
                    setDialog({ schedule, date });
                  }}
                  onAssign={() => {
                    if (readOnly) return;
                    if (isVirtual) setDayOffOpen(true);
                    else if (emergency) setEmergencyEditId(emergency.id);
                    else setAssigningId(schedule.id);
                  }}
                  onEditDayOff={isOff && !readOnly ? () => setDayOffOpen(true) : undefined}
                  returning={returningId === schedule.id}
                  returnDisabled={returningId !== null}
                  onToggleReturned={() => handleReturnClick(schedule)}
                  onToggleFactory={() => void handleFactoryClick(schedule)}
                  emergency={emergency}
                  carryOver={isCarryOver}
                  memberById={memberById}
                  emergencyBusy={emergencyBusyId === schedule.id}
                  anyBusy={emergencyBusyId !== null}
                  onBeginEmergency={(em) => setEmergencyBeginId(em.id)}
                  onOpenEmergency={(em) => setEmergencyEditId(em.id)}
                  onToggleEmergencyReturned={(em) => handleEmergencyReturnClick(em)}
                />
                );
              })}

              {unplacedMembers.length > 0 && (
                <div
                  className={`${readOnly ? ROW_GRID_READONLY_CLASS : ROW_GRID_CLASS} border-b border-slate-300 last:border-b-0 bg-slate-50 sm:border-b-2`}
                >
                  <div className={readOnly ? PLACE_GRID_READONLY_CLASS : PLACE_GRID_CLASS}>
                    <div className={UNPLACED_LABEL_CELL_CLASS} aria-hidden="true" />
                    <div className={UNPLACED_MAGNET_CELL_CLASS}>
                      {unplacedMembers.map((member) => (
                        <NameMagnet key={member.id} member={member} size="xs" />
                      ))}
                    </div>
                  </div>
                  <div className={`${RETURN_CELL_CLASS} py-1`} aria-hidden="true" />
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
          readOnly={readOnly}
        />
      )}

      {returnEdit && !readOnly && returnEdit.kind === "schedule" && returnEdit.schedule.returned_at && (
        <ReturnEditDialog
          scheduleDate={returnEdit.schedule.schedule_date}
          returnedAt={returnEdit.schedule.returned_at}
          busy={returnEditBusy}
          error={returnEditError}
          onSave={(iso) => void saveReturnEdit(iso)}
          onClear={() => void clearReturnEdit()}
          onClose={() => {
            if (!returnEditBusy) {
              setReturnEdit(null);
              setReturnEditError(null);
            }
          }}
        />
      )}
      {returnEdit && !readOnly && returnEdit.kind === "emergency" && returnEdit.emergency.returned_at && (
        <ReturnEditDialog
          title="突発の帰社時刻を直す"
          scheduleDate={returnEdit.scheduleDate}
          returnedAt={returnEdit.emergency.returned_at}
          busy={returnEditBusy}
          error={returnEditError}
          onSave={(iso) => void saveReturnEdit(iso)}
          onClear={() => void clearReturnEdit()}
          onClose={() => {
            if (!returnEditBusy) {
              setReturnEdit(null);
              setReturnEditError(null);
            }
          }}
        />
      )}

      {editingEmergency && editingEmergencySchedule && !readOnly && (
        <EmergencyDialog
          key={editingEmergency.id}
          emergency={editingEmergency}
          schedule={editingEmergencySchedule}
          members={members}
          onClose={closeEmergency}
          onChanged={handleEmergencyChanged}
        />
      )}

      {emergencyDraftOpen && !readOnly && (
        <EmergencyDialog
          key="emergency-draft"
          mode="create"
          scheduleDate={date}
          members={members}
          onClose={closeEmergencyDraft}
          onChanged={handleEmergencyChanged}
        />
      )}

      {beginningEmergency && !readOnly && (
        <EmergencyBeginDialog
          key={`begin-${beginningEmergency.id}`}
          emergency={beginningEmergency}
          members={members}
          onClose={closeEmergencyBegin}
          onBegan={() => {
            setEmergencyBeginId(null);
            void reloadAll().then(() => setEmergencyEditId(beginningEmergency.id));
          }}
        />
      )}

      {dayOffOpen && !readOnly && (
        <DayOffDialog
          date={date}
          memberIds={dayOffIds}
          periods={dayOffPeriods}
          members={members}
          onClose={closeDayOff}
          onChanged={handleDayInfoChanged}
        />
      )}
      {noteOpen && !readOnly && (
        <DayNoteDialog date={date} note={dayNote} onClose={closeNote} onChanged={handleDayInfoChanged} />
      )}

      {assigning && !readOnly && (
        <MemberAssignDialog
          schedule={assigning}
          members={members}
          daySchedules={daySchedules}
          onClose={closeAssign}
          onSaved={handleAssigned}
        />
      )}

      {scanOpen && !readOnly && (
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
  /** 工場作業にする / 外す */
  onToggleFactory: () => void;
  /** この予定の突発対応（無ければ null） */
  emergency: ScheduleEmergency | null;
  /** 未対応の繰り越し表示 */
  carryOver?: boolean;
  memberById: Map<string, ScheduleMember>;
  /** この予定の突発対応を保存中 */
  emergencyBusy: boolean;
  /** どこかの突発対応を保存中（連打防止） */
  anyBusy: boolean;
  onBeginEmergency: (emergency: ScheduleEmergency) => void;
  onOpenEmergency: (emergency: ScheduleEmergency) => void;
  onToggleEmergencyReturned: (emergency: ScheduleEmergency) => void;
  readOnly?: boolean;
  /** 閲覧専用端末向けのスマホ寄りコンパクト（事務所常時表示の大画面は維持） */
  compactView?: boolean;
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
  onToggleFactory,
  emergency,
  carryOver = false,
  emergencyBusy,
  anyBusy,
  onBeginEmergency,
  onOpenEmergency,
  onToggleEmergencyReturned,
  readOnly = false,
  compactView = false,
}: PlaceRowProps) {
  const isVisit = schedule.entry_type === "visit";
  const hasEmergency = isVisit && emergency !== null;
  const emergencyStatus = hasEmergency ? emergencyResponseStatus(emergency) : null;
  const emergencyReturned = hasEmergency ? isEmergencyReturned(emergency) : false;
  const returnedAt = hasEmergency ? emergency.returned_at : schedule.returned_at;
  const returned = isVisit && (hasEmergency ? emergencyReturned : returnedAt !== null);
  const emergencyStatusLabel = hasEmergency ? emergencyResponseStatusLabel(emergency) : null;
  const receivedLabel = hasEmergency ? emergencyReceivedLabel(emergency) : null;
  const requester = scheduleRequesterNote(schedule);
  const timeRange = formatTimeRange(schedule.start_time, schedule.end_time);
  const equipmentUnitsForRow =
    isVisit && !hasEmergency ? getEquipmentUnits(schedule) : [];
  const dual = equipmentUnitsForRow.length >= 2;
  const multiLabel = multiEquipmentLabel(equipmentUnitsForRow.length);
  /** 突発は機器・作業を別行表示するため、通常の details 行には載せない */
  const details = dual || hasEmergency
    ? []
    : [timeRange, schedule.equipment_name, schedule.inspection_type].filter(Boolean);
  const emergencyNameLine = hasEmergency
    ? [schedule.customer_name.trim(), schedule.site_name.trim()].filter(Boolean).join("　") ||
      "突発対応先未入力"
    : "";

  const rowGrid = readOnly ? ROW_GRID_READONLY_CLASS : ROW_GRID_CLASS;
  const placeGrid = readOnly ? PLACE_GRID_READONLY_CLASS : PLACE_GRID_CLASS;
  const stampPhone = compactView ? 16 : 22;

  const emergencyRowClass = hasEmergency
    ? returned
      ? "bg-emerald-50 ring-inset ring-2 ring-emerald-400"
      : "bg-orange-50 ring-inset ring-2 ring-orange-400"
    : returned
      ? "bg-emerald-50 ring-inset ring-2 ring-emerald-400"
      : "";

  const labelClass = returned
    ? "border-r-emerald-600 bg-emerald-100"
    : hasEmergency
      ? "border-r-orange-500 bg-orange-100"
      : isVisit
        ? visitLabelClass(schedule, false)
        : LABEL_CELL_COLORS[schedule.entry_type];

  return (
    <div
      className={`border-b border-slate-300 last:border-b-0 ${
        compactView ? "sm:border-b-2" : "border-b-2"
      } ${hasEmergency && !returned ? "border-orange-300" : ""}`}
    >
      <div className={`${rowGrid} ${emergencyRowClass}`}>
        <div className={placeGrid}>
          <button
            type="button"
            onClick={onOpen}
            className={`relative ${LABEL_CELL_CLASS} text-left hover:brightness-95 active:brightness-90 ${
              compactView ? "px-1 py-1 sm:px-3 sm:py-4 md:px-5" : ""
            } ${labelClass}`}
          >
            {dual && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-1 left-1 right-0 translate-x-1.5 overflow-hidden rounded-md border border-sky-400 bg-sky-200 sm:translate-x-2"
                style={{ zIndex: 0 }}
              >
                <span className="flex h-[18px] items-center justify-center px-1 text-center text-xs font-bold leading-none text-sky-950 sm:h-5 sm:text-sm md:h-[22px] md:text-base">
                  {multiLabel}
                </span>
              </span>
            )}
            {schedule.case_owner && (
              <span
                className={`absolute right-0.5 z-10 sm:right-1 ${dual ? "top-5 sm:top-7 md:top-8" : "top-0.5 sm:top-1"}`}
              >
                <span className="sm:hidden">
                  <CaseOwnerStamp name={schedule.case_owner} size="xs" boxPx={stampPhone} />
                </span>
                <span className="hidden sm:inline md:hidden">
                  <CaseOwnerStamp name={schedule.case_owner} size="md" />
                </span>
                <span className="hidden md:inline">
                  <CaseOwnerStamp name={schedule.case_owner} size="lg" />
                </span>
              </span>
            )}
            <span
              className={`relative z-[1] flex min-w-0 flex-col ${
                dual ? "pt-4 sm:pt-5 md:pt-[22px]" : ""
              }`}
            >
            {isVisit ? (
              <>
                <span
                  className={`break-words font-bold leading-snug text-slate-900 ${
                    compactView
                      ? `text-[11px] sm:text-lg md:text-xl ${schedule.case_owner ? "pr-6 sm:pr-10" : ""}`
                      : `text-[12px] sm:text-2xl md:text-3xl ${schedule.case_owner ? "pr-7 sm:pr-16" : ""}`
                  }`}
                >
                  {schedule.is_tentative && (
                    <span className="mr-0.5 inline-block rounded border border-orange-400 bg-amber-100 px-0.5 py-px align-middle text-[9px] font-bold text-orange-800 sm:mr-1 sm:px-1.5 sm:py-0.5 sm:text-base">
                      仮
                    </span>
                  )}
                  {carryOver && (
                    <span className="mr-0.5 inline-block rounded border border-orange-500 bg-orange-200 px-0.5 py-px align-middle text-[9px] font-bold text-orange-900 sm:mr-1 sm:px-1.5 sm:py-0.5 sm:text-sm">
                      繰り越し
                    </span>
                  )}
                  {hasEmergency ? emergencyNameLine : scheduleTitle(schedule)}
                  {receivedLabel && (
                    <span className="ml-1 whitespace-nowrap text-[10px] font-bold text-orange-800 sm:ml-2 sm:text-base md:text-lg">
                      {receivedLabel}
                    </span>
                  )}
                </span>
                {hasEmergency && (
                  <>
                    {schedule.equipment_name.trim() && (
                      <span
                        className={`mt-0.5 break-words leading-snug text-slate-700 sm:mt-1 ${
                          compactView ? "text-[10px] sm:text-base" : "text-[10px] sm:text-base md:text-lg"
                        }`}
                      >
                        {schedule.equipment_name.trim()}
                      </span>
                    )}
                    {schedule.inspection_type.trim() && (
                      <span
                        className={`mt-0.5 break-words font-bold leading-snug text-red-700 sm:mt-1 ${
                          compactView ? "text-[10px] sm:text-base" : "text-[10px] sm:text-base md:text-lg"
                        }`}
                      >
                        {schedule.inspection_type.trim()}
                      </span>
                    )}
                  </>
                )}
                {!hasEmergency && seriesLabel(schedule) && (
                  <span
                    className="mt-0.5 inline-flex items-center text-[10px] font-bold text-slate-700 sm:mt-1 sm:text-base"
                    style={{
                      borderLeft: `4px solid ${seriesAccent(schedule.series_id) ?? "#94a3b8"}`,
                      paddingLeft: 4,
                    }}
                  >
                    {seriesLabel(schedule)}
                  </span>
                )}
                {!hasEmergency && requester && (
                  <span className="mt-0.5 break-words text-[10px] leading-snug text-slate-600 sm:mt-1 sm:text-base">
                    依頼者：{requester}
                  </span>
                )}
                {!hasEmergency && dual && (
                  <span className="mt-0.5 space-y-0.5 break-words text-[10px] leading-snug text-slate-700 sm:mt-1.5 sm:text-base">
                    {equipmentUnitsForRow.map((unit) => (
                      <span key={`eq-${unit.unit_index}`} className="block">
                        {unit.unit_index}台目：
                        {[unit.equipment_name, unit.inspection_type].filter(Boolean).join("　") ||
                          "—"}
                      </span>
                    ))}
                    {timeRange && <span className="block">{timeRange}</span>}
                  </span>
                )}
              </>
            ) : (
              <span
                className={`self-start rounded px-1.5 py-0.5 text-[12px] font-bold text-white sm:rounded-lg sm:px-3 sm:py-1.5 sm:text-2xl md:text-3xl ${
                  PLACE_CHIP_COLORS[schedule.entry_type]
                } ${schedule.case_owner ? "mr-7 sm:mr-16" : ""}`}
              >
                  {schedule.is_tentative && (
                    <span className="mr-0.5 inline-block rounded border border-orange-400 bg-amber-100 px-0.5 py-px align-middle text-[9px] font-bold text-orange-800 sm:mr-1 sm:px-1.5 sm:py-0.5 sm:text-sm">
                      仮
                    </span>
                  )}
                {scheduleTitle(schedule)}
              </span>
            )}
            {!isVisit && seriesLabel(schedule) && (
              <span
                className="mt-0.5 inline-flex items-center text-[10px] font-bold text-slate-700 sm:mt-1 sm:text-base"
                style={{
                  borderLeft: `4px solid ${seriesAccent(schedule.series_id) ?? "#94a3b8"}`,
                  paddingLeft: 4,
                }}
              >
                {seriesLabel(schedule)}
              </span>
            )}
            {details.length > 0 && (
              <span className="mt-0.5 break-words text-[10px] leading-snug text-slate-600 sm:mt-1.5 sm:text-base">
                {details.join("　")}
              </span>
            )}
            </span>
          </button>
          <button
            type="button"
            onClick={readOnly ? onOpen : onAssign}
            className={`${MAGNET_CELL_CLASS} ${compactView ? "min-h-8 py-0.5 sm:min-h-16" : ""} text-left hover:bg-yellow-50 active:bg-yellow-100`}
          >
            {members.length > 0 ? (
              members.map((member) => (
                <NameMagnet
                  key={member.id}
                  member={member}
                  size={compactView ? "phone" : "xs"}
                  holidayRequest={requestedIds.has(member.id)}
                  periodLabel={
                    requestedIds.has(member.id) ? dayOffPeriodBadge(dayOffPeriods[member.id]) : null
                  }
                  badge={
                    requestedIds.has(member.id)
                      ? { label: "希望", tone: "request" }
                      : warnIds.has(member.id)
                        ? { label: "⚠", tone: "warn" }
                        : undefined
                  }
                />
              ))
            ) : null}
            {!readOnly && (
            <span
              className={`rounded-full border border-dashed px-1.5 py-0.5 text-[9px] font-bold sm:border-2 sm:px-3 sm:py-1 sm:text-base ${
                members.length > 0
                  ? "border-slate-300 text-slate-500"
                  : "border-emerald-600 bg-white text-emerald-800"
              }`}
            >
              {members.length > 0 ? "変更" : "＋担当"}
            </span>
            )}
            {schedule.notes && (
              <span className="w-full break-words text-[10px] text-slate-600 sm:text-base">メモ：{schedule.notes}</span>
            )}
          </button>
        </div>
        <div className={`${RETURN_CELL_CLASS} ${isVisit ? "flex-col gap-0.5 py-0.5 sm:gap-1 sm:py-1.5" : ""}`}>
          {readOnly ? (
            isVisit ? (
              <div
                className={`flex min-h-8 w-full flex-col items-center justify-center rounded-md px-0.5 py-1 text-center leading-tight sm:min-h-[3.5rem] sm:rounded-xl sm:px-1 sm:py-2 ${
                  returned
                    ? "bg-emerald-600 text-white"
                    : hasEmergency
                      ? "border border-orange-400 bg-orange-50 text-orange-900 sm:border-2"
                      : schedule.is_factory_work
                        ? "bg-blue-600 text-white"
                        : "border border-slate-300 bg-white text-slate-600 sm:border-2"
                }`}
                aria-label={
                  returned
                    ? returnedAt
                      ? `帰社済 ${returnedTimeFormatter.format(new Date(returnedAt))}`
                      : "帰社済"
                    : hasEmergency
                      ? `突発・${emergencyStatusLabel ?? "未帰社"}`
                      : schedule.is_factory_work
                        ? "工場作業"
                        : "未帰社"
                }
              >
                {returned ? (
                  <>
                    <span className="text-[10px] font-bold sm:text-base">帰社済</span>
                    {returnedAt && (
                      <span className="mt-0.5 text-[8px] font-bold tracking-wide opacity-95 sm:mt-1 sm:text-sm">
                        {returnedTimeFormatter.format(new Date(returnedAt))}
                      </span>
                    )}
                  </>
                ) : hasEmergency ? (
                  <span className="text-[10px] font-bold sm:text-base">
                    {emergencyStatusLabel ?? "未対応"}
                  </span>
                ) : schedule.is_factory_work ? (
                  <span className="text-[10px] font-bold sm:text-base">工場作業</span>
                ) : (
                  <span className="text-[10px] font-bold sm:text-base">未帰社</span>
                )}
              </div>
            ) : null
          ) : hasEmergency && emergencyStatus === "not_started" ? (
            <button
              type="button"
              onClick={() => onBeginEmergency(emergency)}
              disabled={anyBusy || returnDisabled}
              className={`flex min-h-10 w-full flex-col items-center justify-center rounded-md border border-orange-600 bg-orange-500 px-0.5 py-1 font-bold leading-tight text-white shadow-inner hover:bg-orange-600 disabled:cursor-wait disabled:opacity-60 sm:min-h-[4.5rem] sm:rounded-xl sm:border-2 sm:px-1 sm:py-2`}
            >
              <span className="text-[11px] sm:text-2xl">{emergencyBusy ? "…" : "突発"}</span>
              <span className="mt-0.5 text-[8px] font-bold sm:text-sm">未対応</span>
            </button>
          ) : hasEmergency && emergencyStatus === "in_progress" ? (
            <>
              <button
                type="button"
                onClick={() => onOpenEmergency(emergency)}
                className="flex min-h-8 w-full flex-col items-center justify-center rounded-md border border-orange-600 bg-orange-500 px-0.5 py-1 font-bold leading-tight text-white hover:bg-orange-600 sm:min-h-12 sm:rounded-xl sm:border-2 sm:px-1 sm:py-2"
              >
                <span className="text-[11px] sm:text-xl">対応中</span>
              </button>
              <button
                type="button"
                onClick={() => onToggleEmergencyReturned(emergency)}
                disabled={anyBusy || returnDisabled}
                className={`flex h-5 w-full items-center justify-center rounded border border-emerald-600 bg-white text-[9px] font-bold leading-none text-emerald-800 hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60 sm:h-7 sm:rounded-md sm:border-2 sm:text-sm ${
                  emergencyBusy ? "opacity-60" : ""
                }`}
              >
                {emergencyBusy ? "…" : "帰社"}
              </button>
            </>
          ) : hasEmergency && emergencyStatus === "returned" ? (
            <button
              type="button"
              onClick={() => onToggleEmergencyReturned(emergency)}
              disabled={anyBusy || returnDisabled}
              className="flex min-h-10 w-full flex-col items-center justify-center rounded-md border border-emerald-800 bg-emerald-600 px-0.5 py-1 font-bold leading-tight text-white hover:bg-emerald-700 disabled:cursor-wait sm:min-h-[4.5rem] sm:rounded-xl sm:border-2 sm:px-1 sm:py-2"
            >
              <span className="text-[10px] sm:text-xl">帰社済</span>
              {returnedAt && (
                <span className="mt-0.5 text-[8px] font-bold tracking-wide sm:mt-1 sm:text-base">
                  {returnedTimeFormatter.format(new Date(returnedAt))}
                </span>
              )}
            </button>
          ) : (
            isVisit && schedule.is_factory_work ? (
              <>
                <button
                  type="button"
                  onClick={onToggleFactory}
                  disabled={returnDisabled}
                  aria-pressed
                  title="もう一度押すと工場作業を外します"
                  className={`flex min-h-10 w-full flex-col items-center justify-center rounded-md border border-blue-800 bg-blue-600 px-0.5 py-1 font-bold leading-tight text-white hover:bg-blue-700 disabled:cursor-wait sm:min-h-[4.5rem] sm:rounded-xl sm:border-2 sm:px-1 sm:py-2 ${
                    returnDisabled && !returning ? "opacity-60" : ""
                  }`}
                >
                  <span className="text-[11px] sm:text-xl">{returning ? "…" : "工場作業"}</span>
                </button>
                <button
                  type="button"
                  onClick={onToggleReturned}
                  disabled={returnDisabled}
                  className="flex h-5 w-full items-center justify-center rounded border border-emerald-600 bg-white text-[9px] font-bold leading-none text-emerald-800 hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60 sm:h-6 sm:rounded-md sm:border-2 sm:text-sm"
                >
                  帰社
                </button>
              </>
            ) : (
            isVisit && (
              <>
                <button
                  type="button"
                  onClick={onToggleReturned}
                  disabled={returnDisabled}
                  aria-pressed={returned}
                  className={`flex min-h-10 w-full flex-col items-center justify-center rounded-md border px-0.5 py-1 font-bold leading-tight disabled:cursor-wait sm:min-h-[4.5rem] sm:rounded-xl sm:border-2 sm:px-1 sm:py-2 ${
                    returned
                      ? "border-emerald-800 bg-emerald-600 text-white hover:bg-emerald-700"
                      : "border-emerald-600 bg-white text-emerald-800 hover:bg-emerald-50"
                  } ${returnDisabled && !returning ? "opacity-60" : ""}`}
                >
                  {returning ? (
                    <span className="text-[10px] sm:text-lg">…</span>
                  ) : returned ? (
                    <>
                      <span className="text-[10px] sm:text-xl">✓帰社</span>
                      {schedule.returned_at && (
                        <span className="mt-0.5 text-[8px] font-bold tracking-wide sm:mt-1 sm:text-base">
                          {returnedTimeFormatter.format(new Date(schedule.returned_at))}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-[11px] sm:text-xl">帰社</span>
                  )}
                </button>
                {!returned && (
                  <button
                    type="button"
                    onClick={onToggleFactory}
                    disabled={returnDisabled}
                    className="flex h-5 w-full items-center justify-center rounded border border-blue-600 bg-white text-[9px] font-bold leading-none text-blue-700 hover:bg-blue-50 active:bg-blue-100 disabled:cursor-wait disabled:opacity-60 sm:h-6 sm:rounded-md sm:border-2 sm:text-sm"
                  >
                    {returning ? "…" : "工場作業"}
                  </button>
                )}
              </>
            )
            )
          )}
          {!readOnly && !isVisit && onEditDayOff && (
            <button
              type="button"
              onClick={onEditDayOff}
              className="flex min-h-8 w-full flex-col items-center justify-center rounded-md border border-red-300 bg-white px-0.5 text-[9px] font-bold leading-tight text-red-700 hover:bg-red-50 active:bg-red-100 sm:min-h-12 sm:rounded-xl sm:border-2 sm:px-1 sm:text-sm"
            >
              <span>休み希望</span>
              <span>✎</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
