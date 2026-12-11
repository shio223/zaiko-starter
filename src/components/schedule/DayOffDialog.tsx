"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { saveDayOffRequests } from "@/lib/supabase/schedule-day-info";
import type { ScheduleMember } from "@/lib/types/schedule";
import { DAY_OFF_PERIODS, normalizeDayOffPeriod, type DayOffPeriod } from "@/lib/schedule/day-off-period";
import { getSelectableScheduleMembers } from "@/lib/utils/schedule";
import { formatFullDate } from "@/lib/utils/schedule-date";

type DayOffDialogProps = {
  /** YYYY-MM-DD */
  date: string;
  /** いま休み希望を出している社員ID */
  memberIds: string[];
  /** 社員IDごとの時間帯。未指定は終日 */
  periods?: Record<string, string>;
  members: ScheduleMember[];
  onClose: () => void;
  /** 保存・削除のあと（画面の読み直し） */
  onChanged: () => void;
};

const BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";

/**
 * その日の休み希望者を、社員マスタから複数人選んで登録・変更・削除する（日付ごとに保存）。
 * 予定（schedules）には書き込まない。休み希望から外す人がいるときは、削除の確認を出す。
 */
export function DayOffDialog({
  date,
  memberIds,
  periods: initialPeriods,
  members,
  onClose,
  onChanged,
}: DayOffDialogProps) {
  const [selected, setSelected] = useState<string[]>(memberIds);
  const [periods, setPeriods] = useState<Record<string, DayOffPeriod>>(() => {
    const next: Record<string, DayOffPeriod> = {};
    for (const id of memberIds) {
      next[id] = normalizeDayOffPeriod(initialPeriods?.[id]);
    }
    return next;
  });
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  // 社員マスタの有効メンバー全員（非表示でも休み希望に入っている人は残す）
  const choices = useMemo(
    () => getSelectableScheduleMembers(members, memberIds),
    [members, memberIds]
  );
  const nameOf = (id: string) => members.find((m) => m.id === id)?.name ?? "（不明）";

  const removed = memberIds.filter((id) => !selected.includes(id));
  const periodsUnchanged = selected.every(
    (id) => normalizeDayOffPeriod(periods[id]) === normalizeDayOffPeriod(initialPeriods?.[id] ?? (memberIds.includes(id) ? "all_day" : "all_day"))
  ) && memberIds.every((id) => !selected.includes(id) || normalizeDayOffPeriod(periods[id]) === normalizeDayOffPeriod(initialPeriods?.[id]));
  const unchanged = selected.length === memberIds.length && removed.length === 0 && periodsUnchanged;
  const hasExisting = memberIds.length > 0;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (id: string) => {
    setError(null);
    setConfirming(false);
    setSelected((current) =>
      current.includes(id) ? current.filter((v) => v !== id) : [...current, id]
    );
    setPeriods((current) => (current[id] ? current : { ...current, [id]: "all_day" }));
  };

  const commit = async () => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const payload: Record<string, string> = {};
      for (const id of selected) {
        payload[id] = normalizeDayOffPeriod(periods[id]);
      }
      await saveDayOffRequests(date, selected, payload);
      onChanged();
    } catch (err) {
      console.error("[DayOffDialog] save failed", err);
      setError(err instanceof Error ? err.message : "休み希望を保存できませんでした。もう一度お試しください。");
      busyRef.current = false;
      setSaving(false);
      setConfirming(false);
    }
  };

  const save = () => {
    // 休み希望から外す人がいるときは、確認画面を出してから保存する
    if (removed.length > 0) {
      setConfirming(true);
      return;
    }
    void commit();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="day-off-dialog-title"
      onClick={() => {
        if (!saving) {
          onClose();
        }
      }}
    >
      <div
        className="flex max-h-screen-safe w-full flex-col bg-white shadow-2xl sm:max-h-[94vh] sm:max-w-2xl sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b-4 border-red-300 bg-red-50 px-5 py-4 sm:rounded-t-2xl">
          <h2 id="day-off-dialog-title" className="text-2xl font-bold text-red-800 sm:text-3xl">
            休み希望
          </h2>
          <p className="mt-1 text-xl text-slate-700">{formatFullDate(date)}</p>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          <p className="mb-3 text-base text-slate-600">
            休み希望を出した人を選んでください（複数選べます）。時間帯は終日・AM・PMから選べます。予定の有無に関係なく、日付ごとに保存されます。
          </p>
          {choices.length === 0 ? (
            <p className="text-lg text-slate-600">社員マスタがありません。</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {choices.map((member) => {
                const on = selected.includes(member.id);
                const period = normalizeDayOffPeriod(periods[member.id]);
                return (
                  <div
                    key={member.id}
                    className={`rounded-xl border-2 px-2 py-2 ${
                      on ? "border-red-700 bg-red-50" : "border-slate-300 bg-white"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggle(member.id)}
                      aria-pressed={on}
                      disabled={saving}
                      className={`min-h-14 w-full rounded-xl border-2 px-2 text-xl font-bold ${
                        on
                          ? "border-red-700 bg-red-600 text-white"
                          : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                      }`}
                    >
                      {on ? "✓ " : ""}
                      {member.name}
                    </button>
                    {on && (
                      <div className="mt-2 flex gap-2">
                        {DAY_OFF_PERIODS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            disabled={saving}
                            aria-pressed={period === option.value}
                            onClick={() => {
                              setError(null);
                              setConfirming(false);
                              setPeriods((current) => ({ ...current, [member.id]: option.value }));
                            }}
                            className={`min-h-12 flex-1 rounded-lg border-2 px-2 text-lg font-bold ${
                              period === option.value
                                ? "border-orange-700 bg-orange-100 text-orange-900"
                                : "border-slate-300 bg-white text-slate-700"
                            }`}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {error && (
            <p className="mt-4 rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}

          {confirming && (
            <div className="mt-4 rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3" role="alert">
              <p className="text-lg font-bold text-red-900">
                {removed.map(nameOf).join("・")}さんの休み希望を削除します。よろしいですか？
              </p>
              <p className="mt-1 text-base text-red-800">
                今日の配置の「休み」欄からも外れます（手動で登録した「休み」の予定は変わりません）。
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => void commit()}
                  disabled={saving}
                  className="min-h-14 rounded-xl bg-red-700 px-5 text-xl font-bold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {saving ? "保存中…" : "削除して保存"}
                </button>
                <button type="button" onClick={() => setConfirming(false)} disabled={saving} className={BUTTON_CLASS}>
                  やめる
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
          <button
            type="button"
            onClick={save}
            disabled={saving || unchanged}
            className="min-h-14 rounded-xl bg-red-700 px-6 text-xl font-bold text-white shadow hover:bg-red-800 disabled:opacity-60"
          >
            {saving && !confirming ? "保存中…" : "保存"}
          </button>
          {hasExisting && selected.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setSelected([]);
                setConfirming(true);
              }}
              disabled={saving}
              className="min-h-14 rounded-xl border-2 border-red-300 bg-white px-5 text-xl font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              全員の休み希望を削除
            </button>
          )}
          <button type="button" onClick={onClose} disabled={saving} className={`${BUTTON_CLASS} sm:ml-auto`}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
