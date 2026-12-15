"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  addDateKey,
  isBusinessDay,
  isDefaultBusinessDay,
  weekdayLabelJa,
  weekdayOfDateKey,
  type BusinessDayOverridesMap,
} from "@/lib/schedule/business-days";
import { nationalHolidayName } from "@/lib/schedule/national-holidays";
import {
  fetchBusinessDayOverrides,
  saveBusinessDayOverrides,
} from "@/lib/supabase/business-days";

function monthStart(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

function monthEnd(year: number, month: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

function daysInMonth(year: number, month: number): string[] {
  const start = monthStart(year, month);
  const end = monthEnd(year, month);
  const days: string[] = [];
  let current = start;
  while (current <= end) {
    days.push(current);
    current = addDateKey(current, 1);
  }
  return days;
}

/** 会社の営業日・休日の個別設定（祝日・お盆・臨時出勤など） */
export function BusinessDaysPanel() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [overrides, setOverrides] = useState<BusinessDayOverridesMap>({});
  const [supported, setSupported] = useState(true);
  const [canEdit, setCanEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const from = monthStart(year, month);
      const to = monthEnd(year, month);
      const result = await fetchBusinessDayOverrides(from, to);
      setOverrides(result.overrides);
      setSupported(result.supported);
      setCanEdit(result.canEdit);
    } catch (err) {
      setError(err instanceof Error ? err.message : "読み込めませんでした。");
    } finally {
      setBusy(false);
    }
  }, [year, month]);

  useEffect(() => {
    void load();
  }, [load]);

  const days = useMemo(() => daysInMonth(year, month), [year, month]);
  const firstWeekday = weekdayOfDateKey(days[0] ?? "");

  const selectedOverride = selected ? overrides[selected] : null;
  const selectedIsBusiness = selected
    ? isBusinessDay(selected, overrides)
    : false;

  const applyOverride = async (isBusinessDayValue: boolean) => {
    if (!selected || !canEdit) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await saveBusinessDayOverrides({
        upsert: [
          {
            override_date: selected,
            is_business_day: isBusinessDayValue,
            note,
          },
        ],
      });
      setNotice(
        `${selected.slice(5).replace("-", "/")} を${isBusinessDayValue ? "営業日" : "休日"}に設定しました。登録済みの予定は変わりません。`
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存できませんでした。");
    } finally {
      setBusy(false);
    }
  };

  const clearOverride = async () => {
    if (!selected || !canEdit) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await saveBusinessDayOverrides({ removeDates: [selected] });
      setNotice(
        `${selected.slice(5).replace("-", "/")} の個別設定を消し、既定ルールに戻しました。`
      );
      setNote("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "削除できませんでした。");
    } finally {
      setBusy(false);
    }
  };

  const shiftMonth = (delta: number) => {
    const date = new Date(Date.UTC(year, month - 1 + delta, 1));
    setYear(date.getUTCFullYear());
    setMonth(date.getUTCMonth() + 1);
    setSelected(null);
    setNote("");
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="rounded-2xl border-2 border-sky-200 bg-white p-4 sm:p-5">
        <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">営業日設定</h1>
        <p className="mt-2 text-lg text-slate-700">
          既定：月〜金と第1・第3土曜日が営業日。日曜・その他の土曜・国民の祝日（振替休日・国民の休日含む）は休日。
          祝日と第1・第3土曜が重なる日は祝日を優先して休業です。
          お盆・年末年始・臨時出勤など、管理者の個別設定が最優先です。
        </p>
        <p className="mt-1 text-base font-bold text-amber-900">
          設定を後から変えても、すでに登録した予定は自動では増えたり消えたりしません。
        </p>
        {!canEdit && (
          <p className="mt-2 text-base font-bold text-slate-800">
            閲覧のみです。営業日・休日の変更は管理者だけが行えます（管理者ログインが必要です）。
            予定登録時に休日を作業日へ含める操作は、これまでどおり一般利用者もできます。
          </p>
        )}
      </div>

      {!supported && (
        <p className="rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-lg font-bold text-amber-950">
          営業日設定のテーブルが未適用です。`supabase/migrations/034_business_days_and_dual_equipment.sql`
          を適用してください（既定ルールのプレビューは表示できます）。
        </p>
      )}

      {error && (
        <p className="rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-xl bg-emerald-50 px-4 py-3 text-lg font-bold text-emerald-900" role="status">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold"
        >
          ← 前月
        </button>
        <p className="text-2xl font-bold text-slate-900">
          {year}年{month}月
        </p>
        <button
          type="button"
          onClick={() => shiftMonth(1)}
          className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold"
        >
          翌月 →
        </button>
      </div>

      <div className="overflow-x-auto rounded-2xl border-2 border-slate-200 bg-white p-3">
        <div className="grid min-w-[320px] grid-cols-7 gap-1 text-center text-base font-bold text-slate-700">
          {["日", "月", "火", "水", "木", "金", "土"].map((label) => (
            <div key={label} className="py-2">
              {label}
            </div>
          ))}
          {Array.from({ length: firstWeekday }).map((_, index) => (
            <div key={`pad-${index}`} />
          ))}
          {days.map((day) => {
            const business = isBusinessDay(day, overrides);
            const overridden = Boolean(overrides[day]);
            const holiday = nationalHolidayName(day);
            const active = selected === day;
            return (
              <button
                key={day}
                type="button"
                disabled={busy}
                onClick={() => {
                  setSelected(day);
                  setNote(overrides[day]?.note ?? "");
                }}
                className={`min-h-[4.5rem] rounded-xl border-2 px-1 py-2 text-left ${
                  active
                    ? "border-sky-800 ring-2 ring-sky-300"
                    : "border-slate-200"
                } ${
                  business ? "bg-emerald-50 text-emerald-950" : "bg-rose-50 text-rose-950"
                }`}
              >
                <span className={`block text-lg font-bold ${holiday ? "text-rose-800" : ""}`}>
                  {Number(day.slice(8))}
                </span>
                <span className="block text-sm font-bold">
                  {business ? "営業" : "休日"}
                </span>
                {holiday && (
                  <span className="mt-0.5 block truncate text-[10px] font-bold text-rose-800" title={holiday}>
                    {holiday}
                  </span>
                )}
                {overridden && (
                  <span className="mt-0.5 block text-xs font-bold text-sky-800">個別</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {selected && (
        <div className="rounded-2xl border-2 border-slate-200 bg-white p-4 space-y-3">
          <p className="text-xl font-bold text-slate-900">
            {selected.replace(/-/g, "/")}（{weekdayLabelJa(selected)}）
            {nationalHolidayName(selected) && (
              <span className="ml-2 text-lg font-bold text-rose-800">
                {nationalHolidayName(selected)}
              </span>
            )}
          </p>
          <p className="text-lg text-slate-700">
            現在：{selectedIsBusiness ? "営業日" : "休日"}
            {selectedOverride
              ? "（個別設定あり・最優先）"
              : nationalHolidayName(selected)
                ? "（国民の祝日のため休業。個別設定で営業日にもできます）"
                : `（既定：${isDefaultBusinessDay(selected) ? "営業日" : "休日"}）`}
          </p>
          {selectedOverride?.note && !canEdit && (
            <p className="text-base text-slate-700">メモ：{selectedOverride.note}</p>
          )}
          {canEdit ? (
            <>
              <label className="block">
                <span className="mb-1 block text-lg font-bold text-slate-800">メモ（任意）</span>
                <input
                  type="text"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="例：祝日 / お盆 / 臨時出勤"
                  className="w-full rounded-xl border-2 border-slate-300 px-4 py-3 text-xl"
                  disabled={busy}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy || !supported}
                  onClick={() => void applyOverride(true)}
                  className="min-h-14 rounded-xl bg-emerald-700 px-5 text-xl font-bold text-white disabled:opacity-50"
                >
                  営業日にする
                </button>
                <button
                  type="button"
                  disabled={busy || !supported}
                  onClick={() => void applyOverride(false)}
                  className="min-h-14 rounded-xl bg-rose-700 px-5 text-xl font-bold text-white disabled:opacity-50"
                >
                  休日にする
                </button>
                <button
                  type="button"
                  disabled={busy || !supported || !selectedOverride}
                  onClick={() => void clearOverride()}
                  className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-800 disabled:opacity-50"
                >
                  既定に戻す
                </button>
              </div>
            </>
          ) : (
            <p className="rounded-xl bg-slate-100 px-4 py-3 text-base font-bold text-slate-800">
              この日の設定変更は管理者のみ可能です。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
