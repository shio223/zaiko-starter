"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { beginScheduleEmergency } from "@/lib/supabase/schedule-emergencies";
import type { ScheduleEmergency, ScheduleMember } from "@/lib/types/schedule";
import { getSelectableFieldMembers } from "@/lib/utils/schedule";

type EmergencyBeginDialogProps = {
  emergency: ScheduleEmergency;
  members: ScheduleMember[];
  onClose: () => void;
  onBegan: () => void;
};

const BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";

/** 未対応の突発を対応中にする（担当者1人以上・現場担当のみ） */
export function EmergencyBeginDialog({
  emergency,
  members,
  onClose,
  onBegan,
}: EmergencyBeginDialogProps) {
  const [selected, setSelected] = useState<string[]>(emergency.member_ids);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const choices = useMemo(
    () => getSelectableFieldMembers(members, emergency.member_ids),
    [members, emergency.member_ids]
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (id: string) => {
    setError(null);
    setSelected((current) =>
      current.includes(id) ? current.filter((v) => v !== id) : [...current, id]
    );
  };

  const confirm = () => {
    if (selected.length < 1) {
      setError("担当者を1人以上選んでください。");
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true;
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        await beginScheduleEmergency(emergency.id, selected);
        onBegan();
      } catch (err) {
        console.error("[EmergencyBeginDialog]", err);
        setError(err instanceof Error ? err.message : "対応を開始できませんでした。");
        busyRef.current = false;
        setSaving(false);
      }
    })();
  };

  return (
    <div
      className="app-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="emergency-begin-title"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="app-modal-panel sm:max-w-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="app-modal-header border-b-4 border-orange-400 bg-orange-50 px-5 py-4 sm:rounded-t-2xl">
          <h2 id="emergency-begin-title" className="text-2xl font-bold text-orange-900 sm:text-3xl">
            突発の担当者を選ぶ
          </h2>
          <p className="mt-1 text-lg text-slate-700">
            1人以上選んで確定すると対応中になります。
          </p>
        </div>

        <div className="app-modal-body space-y-4 px-5 py-5">
          {choices.length === 0 ? (
            <p className="text-lg text-slate-600">選択できる現場担当者がありません。</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {choices.map((member) => {
                const on = selected.includes(member.id);
                return (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => toggle(member.id)}
                    aria-pressed={on}
                    disabled={saving}
                    className={`min-h-14 rounded-xl border-2 px-2 text-xl font-bold ${
                      on
                        ? "border-orange-700 bg-orange-500 text-white"
                        : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                    }`}
                  >
                    {on ? "✓ " : ""}
                    {member.name}
                  </button>
                );
              })}
            </div>
          )}

          {error && (
            <p className="rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="app-modal-footer flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
          <button
            type="button"
            onClick={confirm}
            disabled={saving || choices.length === 0}
            className="min-h-14 rounded-xl bg-orange-600 px-6 text-xl font-bold text-white shadow hover:bg-orange-700 disabled:opacity-60"
          >
            {saving ? "開始中…" : "確定して対応中にする"}
          </button>
          <button type="button" onClick={onClose} disabled={saving} className={`${BUTTON_CLASS} sm:ml-auto`}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
