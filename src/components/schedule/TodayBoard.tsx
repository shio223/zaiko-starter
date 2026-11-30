"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { MemberAssignDialog } from "@/components/schedule/MemberAssignDialog";
import { NameMagnet } from "@/components/schedule/NameMagnet";
import { PaperScanDialog } from "@/components/schedule/PaperScanDialog";
import { ScanCompletedToast } from "@/components/schedule/ScanCompletedToast";
import {
  ScheduleFormDialog,
  type ScheduleDialogTarget,
} from "@/components/schedule/ScheduleFormDialog";
import { useScheduleData } from "@/components/schedule/useScheduleData";
import { setScheduleReturned } from "@/lib/supabase/schedules";
import {
  SCHEDULE_ENTRY_TYPE_LABELS,
  scheduleRequesterNote,
  scheduleTitle,
  type Schedule,
  type ScheduleEntryType,
  type ScheduleMember,
} from "@/lib/types/schedule";
import { subscribePaperScan } from "@/lib/utils/paper-scan-bridge";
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
const ROW_CLASS =
  "grid w-full grid-cols-[minmax(0,1fr)_8.5rem] border-b-2 border-slate-300 last:border-b-0";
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

const LABEL_CELL_COLORS: Record<ScheduleEntryType, string> = {
  visit: "bg-blue-50",
  office: "bg-emerald-50",
  off: "bg-slate-100",
};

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
  const today = todayDateKey();
  const paramDate = searchParams.get("date");
  const date = isValidDateKey(paramDate) ? paramDate : today;
  const isToday = date === today;

  const { members, memberById, schedules, loading, error, reload } = useScheduleData(date, date);
  const [dialog, setDialog] = useState<ScheduleDialogTarget | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  /** 担当者の割り当てを開いている予定の id */
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [returningId, setReturningId] = useState<string | null>(null);
  const [returnError, setReturnError] = useState<string | null>(null);
  const defaultYear = Number(date.slice(0, 4));

  const daySchedules = useMemo(
    () => schedules.filter((s) => s.schedule_date === date).sort(compareSchedulesForDisplay),
    [schedules, date]
  );

  const unplacedMembers = useMemo(() => {
    const placed = new Set(daySchedules.flatMap((s) => s.member_ids));
    return members.filter((m) => m.is_active && !placed.has(m.id)).sort(compareMembers);
  }, [daySchedules, members]);

  const goToDate = (nextDate: string) => {
    const url = nextDate === today ? "/schedule" : `/schedule?date=${nextDate}`;
    setReturnError(null);
    window.history.replaceState(null, "", url);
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
  useEffect(() => subscribePaperScan(() => setScanOpen(true)), []);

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
        <button type="button" onClick={() => goToDate(addDays(date, -1))} className={NAV_BUTTON_CLASS}>
          ◀ 前の日
        </button>
        <div className="flex items-baseline gap-3">
          <h1 className={`text-3xl font-bold sm:text-4xl ${weekdayTextClass(date)}`}>
            {formatMonthDayWithWeekday(date)}
          </h1>
          {isToday && (
            <span className="rounded-lg bg-yellow-300 px-3 py-1 text-xl font-bold text-yellow-950">今日</span>
          )}
        </div>
        <button type="button" onClick={() => goToDate(addDays(date, 1))} className={NAV_BUTTON_CLASS}>
          次の日 ▶
        </button>
        {!isToday && (
          <button type="button" onClick={() => goToDate(today)} className={NAV_BUTTON_CLASS}>
            今日にもどる
          </button>
        )}

        <div className="flex w-full flex-wrap gap-2 lg:ml-auto lg:w-auto">
          <button
            type="button"
            onClick={() => setDialog({ date, entryType: "visit" })}
            className="min-h-16 flex-1 rounded-xl bg-green-700 px-6 text-2xl font-bold text-white shadow hover:bg-green-800 lg:flex-none"
          >
            ＋ 予定を追加
          </button>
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
        </div>
      </div>

      {(error || returnError) && (
        <p className="mb-4 rounded-xl bg-red-100 px-4 py-3 text-xl font-bold text-red-800" role="alert">
          {error ?? returnError}
        </p>
      )}

      {loading && daySchedules.length === 0 ? (
        <p className="py-10 text-center text-2xl text-slate-500">読み込み中…</p>
      ) : (
        <>
          {daySchedules.length === 0 && !error && (
            <div className="mb-4 rounded-2xl border-2 border-dashed border-slate-300 bg-white px-6 py-10 text-center">
              <p className="text-2xl font-bold text-slate-600">この日の予定はまだありません</p>
              <p className="mt-2 text-xl text-slate-500">「＋ 予定を追加」から登録できます</p>
            </div>
          )}

          {daySchedules.length > 0 && (
            <div className="overflow-hidden rounded-2xl border-2 border-slate-500 bg-white shadow-sm">
              {daySchedules.map((schedule) => (
                <PlaceRow
                  key={schedule.id}
                  schedule={schedule}
                  members={membersOfSchedule(schedule, memberById)}
                  onOpen={() => setDialog({ schedule, date })}
                  onAssign={() => setAssigningId(schedule.id)}
                  returning={returningId === schedule.id}
                  returnDisabled={returningId !== null}
                  onToggleReturned={() => void toggleReturned(schedule)}
                />
              ))}

              {unplacedMembers.length > 0 && (
                <div className={`${ROW_CLASS} bg-slate-50`}>
                  <div className={PLACE_GRID_CLASS}>
                    <div className={`${LABEL_CELL_CLASS} bg-slate-100`}>
                      <span className="text-lg font-bold leading-snug text-slate-600 sm:text-xl md:text-2xl">
                        予定が入っていない人
                      </span>
                    </div>
                    <div className={MAGNET_CELL_CLASS}>
                      {unplacedMembers.map((member) => (
                        <NameMagnet key={member.id} member={member} />
                      ))}
                    </div>
                  </div>
                  <div className={RETURN_CELL_CLASS} />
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

type PlaceRowProps = {
  schedule: Schedule;
  members: ScheduleMember[];
  onOpen: () => void;
  /** 担当者の割り当て・変更・解除を開く */
  onAssign: () => void;
  /** この行の帰社状態を保存中 */
  returning: boolean;
  /** どれかの行で帰社状態を保存中（連打防止） */
  returnDisabled: boolean;
  onToggleReturned: () => void;
};

/** ホワイトボードの1行：左に行き先、中央に名前マグネット、右端に帰社欄 */
function PlaceRow({
  schedule,
  members,
  onOpen,
  onAssign,
  returning,
  returnDisabled,
  onToggleReturned,
}: PlaceRowProps) {
  const isVisit = schedule.entry_type === "visit";
  const returned = isVisit && schedule.returned_at !== null;
  const requester = scheduleRequesterNote(schedule);
  const timeRange = formatTimeRange(schedule.start_time, schedule.end_time);
  const details = [timeRange, schedule.equipment_name, schedule.inspection_type].filter(Boolean);

  return (
    <div
      className={`${ROW_CLASS} ${
        returned ? "bg-emerald-50 ring-inset ring-2 ring-emerald-400" : ""
      }`}
    >
      <div className={PLACE_GRID_CLASS}>
        <button
          type="button"
          onClick={onOpen}
          className={`${LABEL_CELL_CLASS} text-left hover:brightness-95 active:brightness-90 ${
            returned
              ? "border-r-emerald-600 bg-emerald-100"
              : LABEL_CELL_COLORS[schedule.entry_type]
          }`}
        >
          {isVisit ? (
            <>
              <span className="break-words text-xl font-bold leading-snug text-slate-900 sm:text-2xl md:text-3xl">
                {scheduleTitle(schedule)}
              </span>
              {requester && (
                <span className="mt-1 break-words text-sm leading-snug text-slate-600 sm:text-base">
                  依頼者：{requester}
                </span>
              )}
            </>
          ) : (
            <span
              className={`self-start rounded-lg px-3 py-1.5 text-xl font-bold text-white sm:text-2xl md:text-3xl ${
                schedule.entry_type === "office" ? "bg-emerald-700" : "bg-slate-500"
              }`}
            >
              {SCHEDULE_ENTRY_TYPE_LABELS[schedule.entry_type]}
            </span>
          )}
          {details.length > 0 && (
            <span className="mt-1.5 break-words text-sm leading-snug text-slate-600 sm:text-base">
              {details.join("　")}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={onAssign}
          className={`${MAGNET_CELL_CLASS} text-left hover:bg-yellow-50 active:bg-yellow-100`}
        >
          {members.length > 0 ? (
            members.map((member) => <NameMagnet key={member.id} member={member} />)
          ) : (
            <span className="text-xl text-slate-500">担当者が決まっていません</span>
          )}
          <span
            className={`rounded-full border-2 border-dashed px-3 py-1 text-base font-bold ${
              members.length > 0
                ? "border-slate-300 text-slate-500"
                : "border-emerald-600 bg-white text-emerald-800"
            }`}
          >
            {members.length > 0 ? "変更" : "＋ 担当者を割り当てる"}
          </span>
          {schedule.notes && (
            <span className="w-full break-words text-base text-slate-600">メモ：{schedule.notes}</span>
          )}
        </button>
      </div>
      <div className={RETURN_CELL_CLASS}>
        {isVisit && (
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
        )}
      </div>
    </div>
  );
}
