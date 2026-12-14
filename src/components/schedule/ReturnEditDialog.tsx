"use client";

import { useMemo, useState } from "react";
import {
  japanLocalToIso,
  parseJapanHourMinute,
} from "@/lib/schedule/returned-at";

type ReturnEditDialogProps = {
  /** 予定日（YYYY-MM-DD）。編集した時分はこの日の日本時間として保存する */
  scheduleDate: string;
  /** 現在の帰社時刻（ISO） */
  returnedAt: string;
  title?: string;
  busy?: boolean;
  error?: string | null;
  onSave: (returnedAtIso: string) => void;
  onClear: () => void;
  onClose: () => void;
};

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

/**
 * 帰社済みの時刻を直す／帰社登録を取り消す。
 * 初回の帰社登録（現在時刻）はこのダイアログでは扱わない。
 */
export function ReturnEditDialog({
  scheduleDate,
  returnedAt,
  title = "帰社時刻を直す",
  busy = false,
  error = null,
  onSave,
  onClear,
  onClose,
}: ReturnEditDialogProps) {
  const initial = useMemo(
    () => parseJapanHourMinute(returnedAt) ?? { hour: 17, minute: 0 },
    [returnedAt]
  );
  const [hour, setHour] = useState(initial.hour);
  const [minute, setMinute] = useState(initial.minute);
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <div
      className="app-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="return-edit-title"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="app-modal-panel sm:max-w-md"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="app-modal-header flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 id="return-edit-title" className="text-2xl font-bold text-slate-900">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="min-h-12 rounded-xl border-2 border-slate-300 px-4 text-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            閉じる
          </button>
        </div>

        <div className="app-modal-body space-y-5 px-5 py-5">
          <p className="text-base text-slate-600">
            実際の帰社時刻に合わせて時・分を直してください（日付は予定日のままです）。
          </p>

          <div className="flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="mb-1 block text-lg font-bold text-slate-800">時</span>
              <select
                value={hour}
                disabled={busy || confirmClear}
                onChange={(e) => setHour(Number(e.target.value))}
                className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-3 text-2xl font-bold"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}
                  </option>
                ))}
              </select>
            </label>
            <span className="pb-3 text-3xl font-bold text-slate-500">:</span>
            <label className="block">
              <span className="mb-1 block text-lg font-bold text-slate-800">分</span>
              <select
                value={minute}
                disabled={busy || confirmClear}
                onChange={(e) => setMinute(Number(e.target.value))}
                className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-3 text-2xl font-bold"
              >
                {MINUTES.map((m) => (
                  <option key={m} value={m}>
                    {String(m).padStart(2, "0")}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {error && (
            <p className="rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}

          {confirmClear && (
            <div className="rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3" role="alert">
              <p className="text-lg font-bold text-red-900">
                帰社登録を取り消しますか？未帰社に戻ります。
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClear}
                  className="min-h-12 rounded-xl bg-red-700 px-5 text-lg font-bold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {busy ? "取り消し中…" : "取り消す"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmClear(false)}
                  className="min-h-12 rounded-xl border-2 border-slate-300 bg-white px-5 text-lg font-bold text-slate-700"
                >
                  やめる
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="app-modal-footer flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
          {!confirmClear && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => onSave(japanLocalToIso(scheduleDate, hour, minute))}
                className="min-h-14 rounded-xl bg-emerald-700 px-6 text-xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
              >
                {busy ? "保存中…" : "時刻を保存"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmClear(true)}
                className="min-h-14 rounded-xl border-2 border-red-400 bg-white px-5 text-xl font-bold text-red-700 hover:bg-red-50 disabled:opacity-60"
              >
                帰社を取り消す
              </button>
            </>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-h-14 rounded-xl border-2 border-slate-400 bg-white px-5 text-xl font-bold text-slate-700 sm:ml-auto"
          >
            キャンセル
          </button>
        </div>
      </div>
    </div>
  );
}
