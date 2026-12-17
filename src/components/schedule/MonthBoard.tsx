"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { ScheduleDialogTarget } from "@/components/schedule/ScheduleFormDialog";
const ScheduleFormDialog = dynamic(
  () => import("@/components/schedule/ScheduleFormDialog").then((mod) => mod.ScheduleFormDialog),
  { ssr: false }
);
import { DayNoteDialog } from "@/components/schedule/DayNoteDialog";
import { DayOffDialog } from "@/components/schedule/DayOffDialog";
const PaperScanDialog = dynamic(
  () => import("@/components/schedule/PaperScanDialog").then((mod) => mod.PaperScanDialog),
  { ssr: false }
);
import { ScanCompletedToast } from "@/components/schedule/ScanCompletedToast";
import { ScheduleTicket } from "@/components/schedule/ScheduleTicket";
import { useScheduleData } from "@/components/schedule/useScheduleData";
import { useScheduleDisplay } from "@/components/schedule/schedule-display";
import { useScheduleLiveSync } from "@/components/schedule/useScheduleLiveSync";
import { useScheduleDayInfo } from "@/components/schedule/useScheduleDayInfo";
import { useScheduleEmergencies } from "@/components/schedule/useScheduleEmergencies";
import { authedFetch } from "@/lib/api/authed-fetch";
import { DAY_INFO_MISSING_MESSAGE } from "@/lib/supabase/schedule-day-info";
import type { Schedule, ScheduleMember } from "@/lib/types/schedule";
import { ticketCopyDraft } from "@/lib/schedule/ticket-copy";
import { publishCopiedTicket, readCopiedTicket, subscribeCopiedTicket } from "@/lib/schedule/ticket-clipboard";
import { subscribePaperScan } from "@/lib/utils/paper-scan-bridge";
import { compareMembers, groupSchedulesByDate, membersOfSchedule } from "@/lib/utils/schedule";
import { formatDayOffName } from "@/lib/schedule/day-off-period";
import { buildMonthLaneDays, type MonthLaneCell } from "@/lib/schedule/month-lanes";
import { monthAutoScrollAction, monthScrollAnchorDate } from "@/lib/schedule/month-scroll";
import {
  addDays,
  addMonths,
  datesOfMonth,
  dayOfMonth,
  formatMonthKey,
  isValidMonthKey,
  monthKeyOf,
  todayDateKey,
  weekdayLabel,
  weekdayOf,
} from "@/lib/utils/schedule-date";
import {
  layoutForMonthDensity,
  MONTH_DENSITY_LABELS,
  readMonthDensity,
  writeMonthDensity,
  type MonthDensity,
  type MonthDensityLayout,
} from "@/lib/schedule/month-density";
import { nationalHolidayName } from "@/lib/schedule/national-holidays";

/** 日付ごとの備考欄の計算に使う左右の余白（px）。備考欄の位置・大きさは変えない */
const ROW_PADDING = 12;

type DayLayout = {
  /** カード1枚の幅（px） */
  cardWidth: number;
  /** カード同士のすき間（px） */
  gap: number;
  /** カード列の左右の余白（px） */
  pad: number;
  /** 追加ボタン列の幅（px） */
  addWidth: number;
  /** 追加ボタンを縦書きにして詰めるか */
  compact: boolean;
  ticketFullSizeWidth: number;
  dateColWidth: number;
  dayOffVisible: number;
  rowMinHeightRem: number;
  dateDayText: string;
  dateWeekText: string;
  dayOffNameText: string;
};

/**
 * その日のカード配置：画面の表示幅とその日の件数から、全件が横一列に収まるようにカード幅を決める。
 * 件数が多いほど（画面が狭いほど）細くなる。少ない日は上限で止め、必要以上に広げない。
 */
export function dayLayoutFor(
  availableWidth: number | null,
  count: number,
  densityLayout: MonthDensityLayout = layoutForMonthDensity("standard")
): DayLayout {
  const compact =
    availableWidth !== null && availableWidth < densityLayout.compactBelowWidth;
  const gap = compact ? densityLayout.gapCompact : densityLayout.gapComfort;
  const pad = compact ? densityLayout.padCompact : densityLayout.padComfort;
  const addWidth = compact ? 26 : 36;
  const base = {
    gap,
    pad,
    addWidth,
    compact,
    ticketFullSizeWidth: densityLayout.ticketFullSizeWidth,
    dateColWidth: densityLayout.dateColWidth,
    dayOffVisible: densityLayout.dayOffVisible,
    rowMinHeightRem: densityLayout.rowMinHeightRem,
    dateDayText: densityLayout.dateDayText,
    dateWeekText: densityLayout.dateWeekText,
    dayOffNameText: densityLayout.dayOffNameText,
  };
  if (availableWidth === null) {
    return { ...base, cardWidth: densityLayout.cardDefaultWidth };
  }
  const n = Math.max(count, 1);
  const room =
    availableWidth - densityLayout.dateColWidth - pad * 2 - addWidth - gap * n;
  const cardWidth = Math.max(
    densityLayout.cardMinWidth,
    Math.min(densityLayout.cardMaxWidth, Math.floor(room / n))
  );
  return { ...base, cardWidth };
}

function dateTextClass(date: string, holidayName: string | null): string {
  const weekday = weekdayOf(date);
  if (weekday === 0 || holidayName) return "text-rose-800";
  if (weekday === 6) return "text-sky-900";
  return "text-slate-800";
}

function dayRowColors(
  date: string,
  today: string
): {
  row: string;
  dateCell: string;
  linkChip: string;
  holidayName: string | null;
} {
  const holidayName = nationalHolidayName(date);
  const text = dateTextClass(date, holidayName);
  const weekday = weekdayOf(date);
  let row = "bg-slate-50";
  let dateCell = `bg-sky-50 ${text}`;
  let linkChip = "bg-sky-100/80";
  if (weekday === 0) {
    row = "bg-sky-50/70";
    dateCell = `bg-sky-100 ${text}`;
  } else if (holidayName) {
    row = "bg-sky-50/70";
    dateCell = `bg-sky-100 ${text}`;
    linkChip = "bg-rose-50/90";
  } else if (weekday === 6) {
    row = "bg-sky-50/60";
    dateCell = `bg-sky-100 ${text}`;
  }
  if (date < today) {
    return {
      row: "bg-[#E5E7EB]",
      dateCell: `bg-[#D1D5DB] ${text}`,
      linkChip: "bg-transparent",
      holidayName,
    };
  }
  if (date === today) {
    return {
      row,
      dateCell: `bg-yellow-200 ${text}`,
      linkChip: "bg-yellow-100/90",
      holidayName,
    };
  }
  return { row, dateCell, linkChip, holidayName };
}

/** 日本時間の午前0時を越えたら「今日」を更新する */
function useTokyoToday(): string {
  const [today, setToday] = useState(todayDateKey);
  useEffect(() => {
    let timer = 0;
    const arm = () => {
      const nextKey = addDays(todayDateKey(), 1);
      const nextMidnight = new Date(`${nextKey}T00:00:00+09:00`).getTime();
      const wait = Math.max(1000, nextMidnight - Date.now() + 500);
      timer = window.setTimeout(() => {
        setToday(todayDateKey());
        arm();
      }, wait);
    };
    arm();
    const onVisible = () => {
      if (document.visibilityState === "visible") setToday(todayDateKey());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return today;
}

/** 月間予定（ホワイトボード2枚目）：日付ごとに予定チケットを並べる */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function MonthBoard() {
  const searchParams = useSearchParams();
  const today = useTokyoToday();
  const currentMonth = monthKeyOf(today);
  const paramMonth = searchParams.get("ym");
  const [heldMonth, setHeldMonth] = useState<string | null>(null);
  const monthKey =
    heldMonth ?? (isValidMonthKey(paramMonth) ? paramMonth : currentMonth);

  useEffect(() => {
    if (isValidMonthKey(paramMonth)) {
      setHeldMonth(paramMonth);
    }
  }, [paramMonth]);

  const dates = useMemo(() => datesOfMonth(monthKey), [monthKey]);
  const display = useScheduleDisplay();
  const readOnly = display.readOnly;
  const { members, memberById, schedules, loading, error, stale, cacheFetchedAt, reload } =
    useScheduleData(dates[0], dates[dates.length - 1]);
  const schedulesByDate = useMemo(() => groupSchedulesByDate(schedules), [schedules]);
  const scheduleIds = useMemo(() => schedules.map((schedule) => schedule.id), [schedules]);
  const { emergencies } = useScheduleEmergencies(scheduleIds);
  const standaloneEmergencyIds = useMemo(() => {
    const ids = new Set<string>();
    for (const emergency of emergencies) {
      if (emergency.origin === "standalone") ids.add(emergency.schedule_id);
    }
    return ids;
  }, [emergencies]);
  const monthLanes = useMemo(
    () => buildMonthLaneDays(dates, schedulesByDate),
    [dates, schedulesByDate]
  );
  const laneDayByDate = useMemo(() => {
    const map = new Map<string, (MonthLaneCell | undefined)[]>();
    for (const day of monthLanes.days) map.set(day.date, day.cells);
    return map;
  }, [monthLanes.days]);
  const {
    dayOffByDate,
    dayOffPeriodByDate,
    noteByDate,
    supported: dayInfoSupported,
    error: dayInfoError,
    reload: reloadDayInfo,
  } = useScheduleDayInfo(dates[0], dates[dates.length - 1]);
  const refreshLive = useCallback(async () => {
    await Promise.all([reload({ silent: true }), reloadDayInfo()]);
  }, [reload, reloadDayInfo]);
  useScheduleLiveSync(dates[0], dates[dates.length - 1], refreshLive);
  const markUpdated = display.markUpdated;
  useEffect(() => {
    if (!loading) markUpdated();
  }, [loading, markUpdated]);
  /** 休み希望・日付ごとの備考を編集中の日付 */
  const [dayOffDate, setDayOffDate] = useState<string | null>(null);
  const [noteDate, setNoteDate] = useState<string | null>(null);
  const closeDayOff = useCallback(() => setDayOffDate(null), []);
  const closeNote = useCallback(() => setNoteDate(null), []);
  const handleDayInfoChanged = useCallback(() => {
    setDayOffDate(null);
    setNoteDate(null);
    void reloadDayInfo();
  }, [reloadDayInfo]);
  /** 横スクロール枠の幅（カード幅の計算用） */
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [availableWidth, setAvailableWidth] = useState<number | null>(null);
  const [density, setDensity] = useState<MonthDensity>("standard");
  useEffect(() => {
    setDensity(readMonthDensity());
  }, []);
  const densityLayout = useMemo(() => layoutForMonthDensity(density), [density]);
  const setDensityAndPersist = useCallback((next: MonthDensity) => {
    setDensity(next);
    writeMonthDensity(next);
  }, []);
  useEffect(() => {
    const element = scrollerRef.current;
    if (!element) {
      return;
    }
    const measure = () => setAvailableWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") {
      measure();
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [dialog, setDialog] = useState<ScheduleDialogTarget | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copiedSchedule, setCopiedSchedule] = useState<Schedule | null>(() => readCopiedTicket());
  const [pasteDate, setPasteDate] = useState<string | null>(null);
  const [copyToast, setCopyToast] = useState(false);

  const goToMonth = (nextMonth: string) => {
    setHeldMonth(nextMonth);
    const params = new URLSearchParams();
    if (display.lockedDisplay) params.set("display", "always");
    if (nextMonth !== currentMonth) params.set("ym", nextMonth);
    const qs = params.toString();
    const url = qs ? `/schedule/month?${qs}` : "/schedule/month";
    window.history.replaceState(null, "", url);
  };

  const [todayClick, setTodayClick] = useState(0);
  const goToToday = () => {
    goToMonth(currentMonth);
    setTodayClick((count) => count + 1);
  };

  // 初回・月移動・今日ボタンごとに一度だけ。再取得や編集、30秒更新では移動しない。
  const positioned = useRef("");
  useEffect(() => {
    const key = `${monthKey}/${todayClick}`;
    const action = monthAutoScrollAction({
      monthKey,
      currentMonth,
      positionedKey: positioned.current,
      intentKey: key,
    });
    if (loading || availableWidth === null || availableWidth < 80 || action === "none") return;
    let cancelled = false;
    let attempts = 0;
    let timer = 0;

    const place = () => {
      if (cancelled) return;
      const board = scrollerRef.current;
      const shell = board?.closest("main")?.parentElement;
      const inThisMonth = action === "today";
      const anchorDate = monthScrollAnchorDate(today, monthKey);
      const row = inThisMonth
        ? board?.querySelector<HTMLElement>(`[data-date="${anchorDate}"]`) ?? null
        : null;
      if (!board || !shell || (inThisMonth && !row)) {
        if (attempts < 8) {
          attempts += 1;
          timer = window.setTimeout(place, 50);
        }
        return;
      }
      const viewport =
        getComputedStyle(shell).position === "fixed"
          ? shell
          : document.scrollingElement;
      if (!viewport) return;
      board.style.marginBottom = "";
      board.scrollLeft = 0;
      if (row) {
        const header = shell.querySelector("header");
        const top = header ? header.getBoundingClientRect().height : 0;
        const target = viewport.scrollTop + row.getBoundingClientRect().top - top;
        const extra = target + viewport.clientHeight - viewport.scrollHeight;
        if (extra > 0) board.style.marginBottom = `${Math.ceil(extra)}px`;
        viewport.scrollTop = target;
      } else {
        viewport.scrollTop = 0;
      }
      positioned.current = key;
    };

    const frame = requestAnimationFrame(() => {
      if (!cancelled) timer = window.setTimeout(place, 0);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [monthKey, todayClick, loading, today, availableWidth, currentMonth]);

  const closeDialog = useCallback(() => setDialog(null), []);
  const closeScan = useCallback(() => setScanOpen(false), []);
  /** 紙スキャンで全件登録して閉じたときの件数（完了表示用） */
  const [scanDone, setScanDone] = useState<number | null>(null);
  const dismissScanDone = useCallback(() => setScanDone(null), []);
  const handleSaved = useCallback(() => {
    setDialog(null);
    void reload({ silent: true });
  }, [reload]);

  const toggleSales = useCallback(
    (schedule: Schedule) => {
      if (readOnly || schedule.entry_type !== "visit") return;
      const next = !schedule.sales_completed;
      if (!next && !window.confirm("売上完を解除しますか？")) return;
      void authedFetch("/api/bff/schedules/sales-complete", {
        method: "POST",
        body: JSON.stringify({ id: schedule.id, completed: next }),
      }).then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          window.alert(body.error || "売上完を保存できませんでした。");
          return;
        }
        setDialog(null);
        void reload({ silent: true });
      });
    },
    [readOnly, reload]
  );

  useEffect(() => subscribeCopiedTicket(() => setCopiedSchedule(readCopiedTicket())), []);

  const rememberCopy = useCallback((schedule: Schedule) => {
    if (schedule.entry_type !== "visit") return;
    setSelectedId(schedule.id);
    publishCopiedTicket(schedule);
    setCopyToast(true);
    window.setTimeout(() => setCopyToast(false), 1600);
  }, []);

  const openPasted = useCallback(
    (date: string) => {
      if (readOnly || !copiedSchedule) return;
      setPasteDate(date);
      setDialog({
        date,
        entryType: "visit",
        ocrDraft: ticketCopyDraft(copiedSchedule, date) ?? undefined,
      });
    },
    [copiedSchedule, readOnly]
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      if (event.key === "Escape") {
        setSelectedId(null);
        publishCopiedTicket(null);
        setPasteDate(null);
        return;
      }
      const meta = event.ctrlKey || event.metaKey;
      if (!meta || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "c") {
        if (readOnly) return;
        const schedule = schedules.find((item) => item.id === selectedId);
        if (!schedule || schedule.entry_type !== "visit") return;
        event.preventDefault();
        rememberCopy(schedule);
      } else if (key === "v") {
        if (readOnly || !copiedSchedule || !pasteDate) return;
        event.preventDefault();
        openPasted(pasteDate);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [copiedSchedule, openPasted, pasteDate, readOnly, rememberCopy, schedules, selectedId]);

  // 共通ナビ「紙スキャン」から開く
  useEffect(() => subscribePaperScan(() => setScanOpen(true)), []);

  const defaultNewDate = monthKey === currentMonth ? today : dates[0];
  const defaultYear = Number(monthKey.slice(0, 4));

  /** 紙スキャンの確認結果 → 既存の予定登録フォームへ（この時点ではDB保存しない） */
  const handleOcrRegister = useCallback(
    (ocrDraft: NonNullable<ScheduleDialogTarget["ocrDraft"]>) => {
      setScanOpen(false);
      setDialog({
        date: ocrDraft.schedule_date || defaultNewDate,
        entryType: "visit",
        ocrDraft,
      });
    },
    [defaultNewDate]
  );
  return (
    <div>
      <div className="mb-2 flex flex-col gap-1.5 sm:mb-4 sm:gap-3">
        <div className="flex w-full flex-nowrap items-center gap-0.5 sm:gap-2">
          <button
            type="button"
            onClick={() => goToMonth(addMonths(monthKey, -1))}
            className="min-h-8 shrink-0 whitespace-nowrap rounded-md border-2 border-slate-300 bg-white px-1.5 text-[11px] font-bold sm:min-h-14 sm:rounded-xl sm:px-4 sm:text-xl"
          >
            ◀ 前
          </button>
          <h1 className="min-w-0 flex-1 truncate text-center text-base font-bold sm:text-3xl md:text-4xl">
            {formatMonthKey(monthKey)}
          </h1>
          <button
            type="button"
            onClick={() => goToMonth(addMonths(monthKey, 1))}
            className="min-h-8 shrink-0 whitespace-nowrap rounded-md border-2 border-slate-300 bg-white px-1.5 text-[11px] font-bold sm:min-h-14 sm:rounded-xl sm:px-4 sm:text-xl"
          >
            次 ▶
          </button>
          <button
            type="button"
            onClick={goToToday}
            className="min-h-8 shrink-0 whitespace-nowrap rounded-md border-2 border-slate-300 bg-white px-1.5 text-[11px] font-bold sm:min-h-14 sm:rounded-xl sm:px-4 sm:text-xl"
          >
            今日
          </button>
          {loading && <span className="hidden text-xl text-slate-500 sm:inline">読み込み中…</span>}
        </div>

        <div className="flex w-full flex-nowrap items-center gap-0.5 sm:gap-2">
          <div
            className="flex min-w-0 flex-1 items-center gap-0.5 rounded-md border border-slate-300 bg-white p-0.5 sm:flex-none sm:gap-1 sm:rounded-xl sm:border-2 sm:p-1"
            role="group"
            aria-label="表示サイズ"
          >
            <span className="hidden px-2 text-sm font-bold text-slate-600 md:inline">表示サイズ</span>
            {(Object.keys(MONTH_DENSITY_LABELS) as MonthDensity[]).map((key) => {
              const selected = density === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setDensityAndPersist(key)}
                  className={`min-h-7 flex-1 rounded px-1.5 text-[11px] font-bold sm:min-h-12 sm:flex-none sm:rounded-lg sm:px-3 sm:text-lg ${
                    selected
                      ? "bg-sky-800 text-white"
                      : "bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {MONTH_DENSITY_LABELS[key]}
                </button>
              );
            })}
          </div>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setDialog({ date: defaultNewDate, entryType: "visit" })}
              className="min-h-8 shrink-0 whitespace-nowrap rounded-md bg-sky-800 px-2 text-[11px] font-bold text-white shadow hover:bg-sky-900 sm:min-h-16 sm:rounded-xl sm:px-6 sm:text-2xl"
            >
              ＋予定
            </button>
          )}
        </div>
      </div>

      {stale && (
        <p
          className="mb-2 rounded-lg bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-950 sm:mb-3 sm:rounded-xl sm:px-4 sm:py-2 sm:text-base"
          role="status"
        >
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
      {(error || dayInfoError) && (
        <p className="mb-4 rounded-xl bg-red-100 px-4 py-3 text-xl font-bold text-red-800" role="alert">
          {error ?? dayInfoError}
        </p>
      )}
      {!dayInfoSupported && (
        <p className="mb-3 rounded-xl bg-amber-100 px-4 py-2 text-base font-bold text-amber-900" role="status">
          {DAY_INFO_MISSING_MESSAGE}
        </p>
      )}

      <p className="mb-1 text-sm text-slate-500">収まりきらない日は、左右にスクロールして見られます（日付と休み希望は左に固定）。</p>
      {/*
        1日分の予定は、件数にかかわらず横一列（縦には折り返さない）。
        画面幅を超えるときは、この枠の中で横にスクロールする（日付は左に固定）。
      */}
      <div
        ref={scrollerRef}
        className="overflow-x-auto overscroll-x-contain rounded-2xl border-2 border-slate-300 bg-white"
      >
        <div className="w-max min-w-full">
          {dates.map((date) => (
            <DayRow
              key={date}
              date={date}
              isToday={date === today}
              laneCells={laneDayByDate.get(date) ?? []}
              laneCount={monthLanes.laneCount}
              memberById={memberById}
              dayOffIds={dayOffByDate.get(date) ?? []}
              dayOffPeriods={dayOffPeriodByDate.get(date) ?? {}}
              note={noteByDate.get(date) ?? ""}
              availableWidth={availableWidth}
              densityLayout={densityLayout}
              readOnly={readOnly}
              lockedDisplay={display.lockedDisplay}
              onOpen={(schedule) => {
                if (schedule.entry_type === "visit") setSelectedId(schedule.id);
                setDialog({ schedule, date });
              }}
              onAdd={() => setDialog({ date, entryType: "visit" })}
              onCopy={readOnly ? undefined : rememberCopy}
              selectedId={selectedId}
              pasteSelected={pasteDate === date && Boolean(copiedSchedule)}
              onSelectPaste={
                copiedSchedule && !readOnly ? () => setPasteDate(date) : undefined
              }
              onEditDayOff={() => setDayOffDate(date)}
              onEditNote={() => setNoteDate(date)}
              today={today}
              standaloneEmergencyIds={standaloneEmergencyIds}
            />
          ))}
        </div>
      </div>

      {dialog && (
        <ScheduleFormDialog
          key={`${dialog.schedule?.id ?? "new"}-${dialog.date}-${dialog.ocrDraft?.copied ? "copy" : "edit"}`}
          target={dialog}
          members={members}
          loadedSchedules={schedules}
          onClose={closeDialog}
          onSaved={handleSaved}
          readOnly={readOnly}
          onCopyTicket={readOnly ? undefined : rememberCopy}
          copyReady={Boolean(copiedSchedule)}
          onPasteTicket={readOnly ? undefined : openPasted}
          onToggleSales={readOnly ? undefined : toggleSales}
          onFactoryChanged={readOnly ? undefined : () => void reload({ silent: true })}
        />
      )}

      {dayOffDate && !readOnly && (
        <DayOffDialog
          key={dayOffDate}
          date={dayOffDate}
          memberIds={dayOffByDate.get(dayOffDate) ?? []}
          periods={dayOffPeriodByDate.get(dayOffDate) ?? {}}
          members={members}
          onClose={closeDayOff}
          onChanged={handleDayInfoChanged}
        />
      )}
      {noteDate && !readOnly && (
        <DayNoteDialog
          key={noteDate}
          date={noteDate}
          note={noteByDate.get(noteDate) ?? ""}
          onClose={closeNote}
          onChanged={handleDayInfoChanged}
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
      {copyToast && (
        <p
          role="status"
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full bg-blue-700 px-4 py-2 text-sm font-bold text-white shadow"
        >
          コピーしました
        </p>
      )}
    </div>
  );
}

type DayRowProps = {
  date: string;
  isToday: boolean;
  laneCells: (MonthLaneCell | undefined)[];
  laneCount: number;
  memberById: Map<string, ScheduleMember>;
  /** この日の休み希望者の社員ID */
  dayOffIds: string[];
  dayOffPeriods: Record<string, string>;
  /** この日の共通備考（無ければ空文字） */
  note: string;
  availableWidth: number | null;
  densityLayout: MonthDensityLayout;
  readOnly?: boolean;
  lockedDisplay?: boolean;
  onOpen: (schedule: Schedule) => void;
  onAdd: () => void;
  onCopy?: (schedule: Schedule) => void;
  selectedId?: string | null;
  pasteSelected?: boolean;
  onSelectPaste?: () => void;
  onEditDayOff: () => void;
  onEditNote: () => void;
  today: string;
  standaloneEmergencyIds: Set<string>;
};

const DayRow = memo(function DayRow({
  date,
  isToday,
  laneCells,
  laneCount,
  memberById,
  dayOffIds,
  dayOffPeriods,
  note,
  availableWidth,
  densityLayout,
  readOnly = false,
  lockedDisplay = false,
  onOpen,
  onAdd,
  onCopy,
  selectedId = null,
  pasteSelected = false,
  onSelectPaste,
  onEditDayOff,
  onEditNote,
  today,
  standaloneEmergencyIds,
}: DayRowProps) {
  const colors = dayRowColors(date, today);
  const layout = dayLayoutFor(availableWidth, laneCount, densityLayout);
  const dayOffMembers = dayOffIds
    .map((id) => memberById.get(id))
    .filter((member): member is ScheduleMember => Boolean(member))
    .sort(compareMembers);
  const shownDayOff = dayOffMembers.slice(0, layout.dayOffVisible);
  const hiddenDayOff = dayOffMembers.length - shownDayOff.length;
  const requestText = "text-orange-800";
  const slots = Array.from({ length: Math.max(laneCount, 1) }, (_, index) => laneCells[index]);
  const holidayTextClass = colors.holidayName ? "text-rose-800" : "";

  return (
    <div
      data-date={date}
      className={`flex w-full border-b border-slate-200 last:border-b-0 ${colors.row} ${
        isToday ? "relative outline outline-4 -outline-offset-4 outline-amber-400" : ""
      }`}
    >
      {/* 日付・曜日・休み希望は左に固定（横スクロールしても見える）。背景は不透明にして、下の予定が透けないようにする */}
      <div
        style={{ width: layout.dateColWidth }}
        className={`sticky left-0 z-20 flex shrink-0 flex-col items-center border-r border-slate-200 px-0.5 py-1 ${colors.dateCell}`}
      >
        <Link
          href={
            lockedDisplay
              ? date === todayDateKey()
                ? "/schedule?display=always"
                : `/schedule?display=always&date=${date}`
              : `/schedule?date=${date}`
          }
          aria-label={`${dayOfMonth(date)}日の配置を見る${
            colors.holidayName ? `（${colors.holidayName}）` : ""
          }`}
          className={`flex w-full flex-col items-center rounded-md px-0.5 py-0.5 ${colors.linkChip}`}
        >
          <span className={`${layout.dateDayText} font-bold leading-none ${holidayTextClass}`}>
            {dayOfMonth(date)}
          </span>
          <span
            className={`mt-0.5 ${layout.dateWeekText} font-bold leading-tight ${holidayTextClass}`}
          >
            （{weekdayLabel(date)}）
          </span>
          {colors.holidayName && (
            <span
              className={`mt-0.5 max-w-full truncate px-0.5 text-center text-[9px] font-bold leading-tight text-rose-800 sm:text-[10px]`}
              title={colors.holidayName}
            >
              {colors.holidayName}
            </span>
          )}
          {isToday && (
            <span className="mt-0.5 rounded bg-yellow-400 px-1.5 text-xs font-bold text-yellow-950">今日</span>
          )}
        </Link>

        {/* 休み希望：見出し＋名前を小さな赤文字で縦に並べる。見出しの＋／✎ または名前を押すと編集 */}
        <div className={`mt-0.5 w-full rounded bg-orange-100 px-0.5 py-0.5 ${requestText}`}>
          <button
            type="button"
            onClick={readOnly ? undefined : onEditDayOff}
            disabled={readOnly}
            aria-label={`${dayOfMonth(date)}日の休み希望を${dayOffMembers.length > 0 ? "編集" : "登録"}`}
            className={`flex min-h-5 w-full items-center justify-center gap-0.5 rounded text-[10px] font-bold leading-none hover:bg-white/60 active:bg-white/80 disabled:pointer-events-none ${
              dayOffMembers.length > 0 ? "" : "opacity-60"
            }`}
          >
            <span>休み希望</span>
            {!readOnly && (
              <span aria-hidden="true" className="text-xs">
                {dayOffMembers.length > 0 ? "✎" : "＋"}
              </span>
            )}
          </button>
          {dayOffMembers.length > 0 && (
            <button
              type="button"
              onClick={readOnly ? undefined : onEditDayOff}
              disabled={readOnly}
              aria-label={`休み希望：${dayOffMembers.map((m) => formatDayOffName(m.name, dayOffPeriods[m.id])).join("、")}`}
              className="block w-full rounded px-0.5 text-center hover:bg-white/60 active:bg-white/80 disabled:pointer-events-none"
            >
              {shownDayOff.map((member) => (
                <span
                  key={member.id}
                  className={`block break-words ${layout.dayOffNameText} font-bold leading-tight text-orange-800`}
                >
                  {formatDayOffName(member.name, dayOffPeriods[member.id])}
                </span>
              ))}
              {hiddenDayOff > 0 && (
                <span className={`block ${layout.dayOffNameText} font-bold leading-tight text-orange-800`}>
                  ほか{hiddenDayOff}名
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      <div className="flex min-h-full min-w-0 flex-1 flex-col">
        {/* 同一 series_id は同じ列に置き、行の高さまで伸ばして日付境界で縦につながる */}
        <div
          className="flex flex-1 flex-nowrap items-stretch"
          style={{
            minHeight: `${layout.rowMinHeightRem}rem`,
            gap: layout.gap,
            paddingLeft: layout.pad,
            paddingRight: layout.pad,
            paddingTop: layout.pad,
            paddingBottom: note ? layout.pad : layout.pad,
          }}
        >
          <div className="flex min-h-full flex-1 flex-nowrap items-stretch" style={{ gap: layout.gap }}>
            {slots.map((cell, lane) =>
              cell ? (
                <ScheduleTicket
                  key={`${cell.schedule.id}-${lane}`}
                  schedule={cell.schedule}
                  members={membersOfSchedule(cell.schedule, memberById)}
                  onOpen={() => onOpen(cell.schedule)}
                  onCopy={
                    onCopy && cell.schedule.entry_type === "visit"
                      ? () => onCopy(cell.schedule)
                      : undefined
                  }
                  selected={cell.schedule.id === selectedId}
                  width={layout.cardWidth}
                  span={cell.span}
                  showHeader={cell.showHeader}
                  rowPad={layout.pad}
                  boardWidth={availableWidth}
                  variant="month"
                  fullSizeWidth={layout.ticketFullSizeWidth}
                  standaloneEmergency={standaloneEmergencyIds.has(cell.schedule.id)}
                />
              ) : (
                <div
                  key={`empty-${date}-${lane}`}
                  role={onSelectPaste ? "button" : undefined}
                  tabIndex={onSelectPaste ? 0 : undefined}
                  aria-label={onSelectPaste ? `${dayOfMonth(date)}日を貼り付け先にする` : undefined}
                  onClick={onSelectPaste}
                  onKeyDown={
                    onSelectPaste
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelectPaste();
                          }
                        }
                      : undefined
                  }
                  style={{ width: layout.cardWidth }}
                  className={`min-h-[2.5rem] shrink-0 ${
                    pasteSelected ? "rounded-md outline outline-2 outline-blue-600" : ""
                  }`}
                />
              )
            )}
          </div>
          {!readOnly && (
          <div className={`flex shrink-0 flex-col ${layout.compact ? "gap-0.5" : "gap-1"}`} style={{ width: layout.addWidth }}>
            <button
              type="button"
              onClick={onAdd}
              aria-label={`${dayOfMonth(date)}日に予定を追加`}
              className={`flex w-full shrink-0 items-center justify-center rounded-md border-2 border-dashed border-emerald-500 bg-white font-bold leading-none text-emerald-700 hover:bg-emerald-50 active:bg-emerald-100 ${
                layout.compact ? "h-6 text-base" : "h-9 text-2xl"
              }`}
            >
              ＋
            </button>
            {/* 備考がない日は、追加ボタンの下の小さなボタンだけ（行の高さを増やさない） */}
            {!note && (
              <button
                type="button"
                onClick={onEditNote}
                aria-label={`${dayOfMonth(date)}日の備考を追加`}
                className={`flex w-full items-center justify-center rounded-md border border-dashed border-slate-400 bg-white font-bold leading-none text-slate-500 hover:bg-slate-50 active:bg-slate-100 ${
                  layout.compact
                    ? "h-7 whitespace-nowrap text-[8px] [writing-mode:vertical-rl]"
                    : "h-6 text-[10px]"
                }`}
              >
                ＋備考
              </button>
            )}
          </div>
          )}
        </div>

        {/* 日付ごとの共通備考：予定カードの下の独立した横長の欄（薄いグレー）。横スクロールしても枠内に固定 */}
        {note && (
          <button
            type="button"
            onClick={readOnly ? undefined : onEditNote}
            disabled={readOnly}
            aria-label={readOnly ? `${dayOfMonth(date)}日の備考` : `${dayOfMonth(date)}日の備考を編集`}
            // 横スクロールしても、日付欄のすぐ右（left）に固定して全文が読める幅にする
            style={{
              left: layout.dateColWidth + 6,
              width:
                availableWidth === null
                  ? undefined
                  : Math.max(160, availableWidth - layout.dateColWidth - ROW_PADDING),
            }}
            className="sticky z-10 mx-1.5 mb-1.5 flex items-start gap-1.5 rounded-md bg-slate-200/80 px-1.5 py-1 text-left hover:bg-slate-300/70 active:bg-slate-300 disabled:pointer-events-none"
          >
            <span className="mt-px shrink-0 rounded bg-slate-500 px-1 text-[11px] font-bold leading-snug text-white">
              備考
            </span>
            <span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-line break-words text-sm leading-snug text-slate-900">
              {note}
            </span>
            {!readOnly && (
              <span aria-hidden="true" className="shrink-0 px-0.5 text-sm text-slate-500">
                ✎
              </span>
            )}
          </button>
        )}
      </div>
    </div>
  );
});
