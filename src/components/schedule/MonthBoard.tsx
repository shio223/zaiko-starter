"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ScheduleFormDialog,
  type ScheduleDialogTarget,
} from "@/components/schedule/ScheduleFormDialog";
import { PaperScanDialog } from "@/components/schedule/PaperScanDialog";
import { ScheduleTicket } from "@/components/schedule/ScheduleTicket";
import { useScheduleData } from "@/components/schedule/useScheduleData";
import type { Schedule, ScheduleMember } from "@/lib/types/schedule";
import { subscribePaperScan } from "@/lib/utils/paper-scan-bridge";
import { groupSchedulesByDate, membersOfSchedule } from "@/lib/utils/schedule";
import {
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

const NAV_BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-4 text-xl font-bold text-slate-800 hover:bg-slate-50 active:bg-slate-100";

function dayRowColors(date: string): { row: string; dateCell: string } {
  const weekday = weekdayOf(date);
  if (weekday === 0) {
    return { row: "bg-rose-50", dateCell: "bg-rose-100 text-rose-700" };
  }
  if (weekday === 6) {
    return { row: "bg-sky-50", dateCell: "bg-sky-100 text-sky-700" };
  }
  return { row: "bg-white", dateCell: "bg-slate-50 text-slate-800" };
}

/** 月間予定（ホワイトボード2枚目）：日付ごとに予定チケットを並べる */
export function MonthBoard() {
  const searchParams = useSearchParams();
  const today = todayDateKey();
  const currentMonth = monthKeyOf(today);
  const paramMonth = searchParams.get("ym");
  const monthKey = isValidMonthKey(paramMonth) ? paramMonth : currentMonth;

  const dates = useMemo(() => datesOfMonth(monthKey), [monthKey]);
  const { members, memberById, schedules, loading, error, reload } = useScheduleData(
    dates[0],
    dates[dates.length - 1]
  );
  const schedulesByDate = useMemo(() => groupSchedulesByDate(schedules), [schedules]);
  const [dialog, setDialog] = useState<ScheduleDialogTarget | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [scrollToToday, setScrollToToday] = useState(monthKey === currentMonth);
  const todayRowRef = useRef<HTMLDivElement | null>(null);

  const goToMonth = (nextMonth: string) => {
    const url = nextMonth === currentMonth ? "/schedule/month" : `/schedule/month?ym=${nextMonth}`;
    window.history.replaceState(null, "", url);
  };

  const goToToday = () => {
    goToMonth(currentMonth);
    setScrollToToday(true);
  };

  // 今月を表示したら、今日の行が画面外のときだけスクロールして見せる
  useEffect(() => {
    if (!scrollToToday || loading || monthKey !== currentMonth) {
      return;
    }
    const row = todayRowRef.current;
    if (row) {
      const rect = row.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        row.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }
    setScrollToToday(false);
  }, [scrollToToday, loading, monthKey, currentMonth]);

  const closeDialog = useCallback(() => setDialog(null), []);
  const closeScan = useCallback(() => setScanOpen(false), []);
  const handleSaved = useCallback(() => {
    setDialog(null);
    void reload();
  }, [reload]);

  // 共通ナビ「紙スキャン」から開く
  useEffect(() => subscribePaperScan(() => setScanOpen(true)), []);

  const firstHalf = dates.slice(0, 15);
  const secondHalf = dates.slice(15);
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
  const renderColumn = (columnDates: string[]) => (
    <div className="overflow-hidden rounded-2xl border-2 border-slate-300 bg-white">
      {columnDates.map((date) => (
        <DayRow
          key={date}
          date={date}
          isToday={date === today}
          rowRef={date === today ? todayRowRef : undefined}
          schedules={schedulesByDate.get(date) ?? []}
          memberById={memberById}
          onOpen={(schedule) => setDialog({ schedule, date })}
          onAdd={() => setDialog({ date, entryType: "visit" })}
        />
      ))}
    </div>
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => goToMonth(addMonths(monthKey, -1))} className={NAV_BUTTON_CLASS}>
          ◀ 前の月
        </button>
        <h1 className="text-3xl font-bold sm:text-4xl">{formatMonthKey(monthKey)}</h1>
        <button type="button" onClick={() => goToMonth(addMonths(monthKey, 1))} className={NAV_BUTTON_CLASS}>
          次の月 ▶
        </button>
        <button type="button" onClick={goToToday} className={NAV_BUTTON_CLASS}>
          今日
        </button>
        {loading && <span className="text-xl text-slate-500">読み込み中…</span>}

        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
          <button
            type="button"
            onClick={() => setDialog({ date: defaultNewDate, entryType: "visit" })}
            className="min-h-16 flex-1 rounded-xl bg-green-700 px-6 text-2xl font-bold text-white shadow hover:bg-green-800 sm:flex-none"
          >
            ＋ 予定を追加
          </button>
        </div>
      </div>

      {error && (
        <p className="mb-4 rounded-xl bg-red-100 px-4 py-3 text-xl font-bold text-red-800" role="alert">
          {error}
        </p>
      )}

      <div className="grid items-start gap-4 min-[1100px]:grid-cols-2">
        {renderColumn(firstHalf)}
        {renderColumn(secondHalf)}
      </div>

      {dialog && (
        <ScheduleFormDialog
          target={dialog}
          members={members}
          loadedSchedules={schedules}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      )}

      {scanOpen && (
        <PaperScanDialog
          onClose={closeScan}
          members={members}
          defaultYear={defaultYear}
          onRegister={handleOcrRegister}
          onSaved={() => void reload()}
        />
      )}
    </div>
  );
}

type DayRowProps = {
  date: string;
  isToday: boolean;
  rowRef?: Ref<HTMLDivElement>;
  schedules: Schedule[];
  memberById: Map<string, ScheduleMember>;
  onOpen: (schedule: Schedule) => void;
  onAdd: () => void;
};

function DayRow({ date, isToday, rowRef, schedules, memberById, onOpen, onAdd }: DayRowProps) {
  const colors = dayRowColors(date);

  return (
    <div
      ref={rowRef}
      className={`flex border-b border-slate-200 last:border-b-0 ${colors.row} ${
        isToday ? "relative z-10 outline outline-4 -outline-offset-4 outline-amber-400" : ""
      }`}
    >
      <Link
        href={`/schedule?date=${date}`}
        aria-label={`${dayOfMonth(date)}日の配置を見る`}
        className={`flex w-[4.75rem] shrink-0 flex-col items-center justify-center py-2.5 sm:w-20 ${
          isToday ? "bg-amber-300 text-amber-950" : colors.dateCell
        }`}
      >
        <span className="text-3xl font-bold leading-none">{dayOfMonth(date)}</span>
        <span className="mt-1 text-base font-bold sm:text-lg">（{weekdayLabel(date)}）</span>
        {isToday && <span className="mt-1 rounded bg-amber-500 px-1.5 text-sm font-bold text-white">今日</span>}
      </Link>

      <div className="flex min-h-[5.5rem] min-w-0 flex-1 flex-wrap items-start gap-2 p-2 sm:gap-2.5 sm:p-2.5">
        {schedules.map((schedule) => (
          <ScheduleTicket
            key={schedule.id}
            schedule={schedule}
            members={membersOfSchedule(schedule, memberById)}
            onOpen={() => onOpen(schedule)}
          />
        ))}
        <button
          type="button"
          onClick={onAdd}
          aria-label={`${dayOfMonth(date)}日に予定を追加`}
          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border-2 border-dashed border-emerald-500 bg-white text-3xl font-bold text-emerald-700 hover:bg-emerald-50 active:bg-emerald-100"
        >
          ＋
        </button>
      </div>
    </div>
  );
}
