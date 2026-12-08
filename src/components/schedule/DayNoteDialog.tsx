"use client";

import { useEffect, useRef, useState } from "react";
import { saveScheduleDayNote } from "@/lib/supabase/schedule-day-info";
import { formatFullDate } from "@/lib/utils/schedule-date";

type DayNoteDialogProps = {
  /** YYYY-MM-DD */
  date: string;
  /** いまの備考（無ければ空文字） */
  note: string;
  onClose: () => void;
  /** 保存・削除のあと（画面の読み直し） */
  onChanged: () => void;
};

const BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";
const MAX_LENGTH = 1000;

/**
 * その日の共通備考（車検・使用不可のトラック・社内行事など）を、自由入力・複数行で登録・編集・削除する。
 * 個別の予定の備考とは別。予定がない日でも登録できる。
 */
export function DayNoteDialog({ date, note, onClose, onChanged }: DayNoteDialogProps) {
  const [text, setText] = useState(note);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const exists = note.trim() !== "";
  const empty = text.trim() === "";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const commit = async (value: string) => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await saveScheduleDayNote(date, value);
      onChanged();
    } catch (err) {
      console.error("[DayNoteDialog] save failed", err);
      setError(err instanceof Error ? err.message : "備考を保存できませんでした。もう一度お試しください。");
      busyRef.current = false;
      setSaving(false);
      setConfirmDelete(false);
    }
  };

  const save = () => {
    // 既にある備考を空にして保存するときは、削除の確認を出す
    if (empty) {
      if (exists) {
        setConfirmDelete(true);
      }
      return;
    }
    void commit(text);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="day-note-dialog-title"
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
        <div className="border-b-4 border-slate-300 bg-slate-100 px-5 py-4 sm:rounded-t-2xl">
          <h2 id="day-note-dialog-title" className="text-2xl font-bold text-slate-900 sm:text-3xl">
            この日の備考
          </h2>
          <p className="mt-1 text-xl text-slate-700">{formatFullDate(date)}</p>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          <label htmlFor="day-note-text" className="mb-2 block text-base text-slate-600">
            車検、使用不可のトラック、社内行事など、この日全体に関わることを書けます（複数行OK）。個別の予定の備考とは別です。
          </label>
          <textarea
            id="day-note-text"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
              setConfirmDelete(false);
            }}
            rows={6}
            maxLength={MAX_LENGTH}
            autoFocus
            disabled={saving}
            className="w-full max-w-full rounded-xl border-2 border-slate-300 bg-white px-4 py-3 text-xl focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
          />
          <p className="mt-1 text-right text-sm text-slate-500">
            {text.length} / {MAX_LENGTH}
          </p>

          {error && (
            <p className="mt-3 rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}

          {confirmDelete && (
            <div className="mt-3 rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3" role="alert">
              <p className="text-lg font-bold text-red-900">この日の備考を削除します。よろしいですか？</p>
              <div className="mt-3 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => void commit("")}
                  disabled={saving}
                  className="min-h-14 rounded-xl bg-red-700 px-5 text-xl font-bold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {saving ? "削除中…" : "備考を削除"}
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)} disabled={saving} className={BUTTON_CLASS}>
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
            disabled={saving || (empty && !exists) || text === note}
            className="min-h-14 rounded-xl bg-emerald-700 px-6 text-xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
          >
            {saving && !confirmDelete ? "保存中…" : "保存"}
          </button>
          {exists && !confirmDelete && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              disabled={saving}
              className="min-h-14 rounded-xl border-2 border-red-300 bg-white px-5 text-xl font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              備考を削除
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
