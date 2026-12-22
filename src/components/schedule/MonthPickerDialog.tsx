"use client";

import { useEffect, useState } from "react";

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

export function MonthPickerDialog({
  monthKey,
  onSelect,
  onClose,
}: {
  monthKey: string;
  onSelect: (nextMonth: string) => void;
  onClose: () => void;
}) {
  const currentYear = Number(monthKey.slice(0, 4));
  const currentMonth = Number(monthKey.slice(5, 7));
  const [year, setYear] = useState(currentYear);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed left-0 top-0 z-50 flex h-full w-full items-center justify-center bg-slate-900/40 px-3"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="月を選択"
        className="w-full max-w-md rounded-2xl border-2 border-slate-300 bg-white p-3 shadow-lg sm:p-5"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setYear((value) => value - 1)}
            className="min-h-10 rounded-lg border-2 border-slate-300 bg-white px-3 text-base font-bold sm:min-h-12 sm:text-xl"
          >
            ◀ 前年
          </button>
          <p className="min-w-0 flex-1 text-center text-xl font-bold sm:text-3xl">{year}年</p>
          <button
            type="button"
            onClick={() => setYear((value) => value + 1)}
            className="min-h-10 rounded-lg border-2 border-slate-300 bg-white px-3 text-base font-bold sm:min-h-12 sm:text-xl"
          >
            翌年 ▶
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {MONTHS.map((month) => {
            const selected = year === currentYear && month === currentMonth;
            const key = `${year}-${String(month).padStart(2, "0")}`;
            return (
              <button
                key={month}
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(key)}
                className={`min-h-12 rounded-xl border-2 text-lg font-bold sm:min-h-16 sm:text-2xl ${
                  selected
                    ? "border-sky-800 bg-sky-800 text-white"
                    : "border-slate-300 bg-white text-slate-800 hover:bg-sky-50"
                }`}
              >
                {month}月
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mt-3 min-h-10 w-full rounded-lg border-2 border-slate-300 bg-white text-base font-bold sm:min-h-12 sm:text-lg"
        >
          閉じる
        </button>
      </div>
    </div>
  );
}
