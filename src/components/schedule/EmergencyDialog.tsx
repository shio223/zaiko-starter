"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  cancelScheduleEmergency,
  saveScheduleEmergency,
} from "@/lib/supabase/schedule-emergencies";
import {
  scheduleTitle,
  type Schedule,
  type ScheduleEmergency,
  type ScheduleMember,
} from "@/lib/types/schedule";
import { compareMembers } from "@/lib/utils/schedule";

type EmergencyDialogProps = {
  emergency: ScheduleEmergency;
  /** 元の予定（表示するだけ。変更しない） */
  schedule: Schedule;
  members: ScheduleMember[];
  onClose: () => void;
  /** 保存・取り消しのあと（画面の読み直し） */
  onChanged: () => void;
};

const INPUT_CLASS =
  "w-full max-w-full rounded-xl border-2 border-slate-300 bg-white px-4 py-3 text-xl focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200";
const LABEL_CLASS = "mb-2 block text-xl font-bold text-slate-800";
const BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";

/** 突発対応の内容を入力・編集する（依頼者・出頭先・機器名・作業内容・担当者・備考）。取り消しもここから */
export function EmergencyDialog({
  emergency,
  schedule,
  members,
  onClose,
  onChanged,
}: EmergencyDialogProps) {
  const [customer, setCustomer] = useState(emergency.customer_name);
  const [site, setSite] = useState(emergency.site_name);
  const [equipment, setEquipment] = useState(emergency.equipment_name);
  const [inspection, setInspection] = useState(emergency.inspection_type);
  const [notes, setNotes] = useState(emergency.notes);
  const [selected, setSelected] = useState<string[]>(emergency.member_ids);
  const [saving, setSaving] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const choices = useMemo(
    () =>
      members
        .filter((m) => m.is_active || emergency.member_ids.includes(m.id))
        .sort(compareMembers),
    [members, emergency.member_ids]
  );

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
    setSelected((current) =>
      current.includes(id) ? current.filter((v) => v !== id) : [...current, id]
    );
  };

  const run = async (action: () => Promise<void>, failure: string) => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await action();
      onChanged();
    } catch (err) {
      console.error("[EmergencyDialog]", err);
      setError(err instanceof Error ? err.message : failure);
      busyRef.current = false;
      setSaving(false);
    }
  };

  const save = () => {
    if (!site.trim() && !customer.trim()) {
      setError("突発対応先（出頭先）または依頼者を入力してください。");
      return;
    }
    void run(
      () =>
        saveScheduleEmergency(emergency.id, {
          customer_name: customer.trim(),
          site_name: site.trim(),
          equipment_name: equipment.trim(),
          inspection_type: inspection.trim(),
          notes: notes.trim(),
          member_ids: selected,
        }),
      "突発対応を保存できませんでした。もう一度お試しください。"
    );
  };

  const cancelEmergency = () =>
    void run(
      () => cancelScheduleEmergency(emergency.id),
      "突発対応を取り消せませんでした。もう一度お試しください。"
    );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="emergency-dialog-title"
      onClick={() => {
        if (!saving) {
          onClose();
        }
      }}
    >
      <div
        className="flex max-h-[100dvh] w-full flex-col bg-white shadow-2xl sm:max-h-[94vh] sm:max-w-3xl sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b-4 border-orange-400 bg-orange-50 px-5 py-4 sm:rounded-t-2xl">
          <h2 id="emergency-dialog-title" className="text-2xl font-bold text-orange-900 sm:text-3xl">
            突発対応
          </h2>
          <p className="mt-1 break-words text-lg text-slate-700">
            元の予定：{scheduleTitle(schedule)}（元の予定は変更されません）
          </p>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <div>
            <label htmlFor="emergency-site" className={LABEL_CLASS}>
              突発対応先（出頭先）
            </label>
            <input
              id="emergency-site"
              type="text"
              value={site}
              onChange={(e) => setSite(e.target.value)}
              className={INPUT_CLASS}
              autoFocus
            />
          </div>
          <div>
            <label htmlFor="emergency-customer" className={LABEL_CLASS}>
              依頼者
            </label>
            <input
              id="emergency-customer"
              type="text"
              value={customer}
              onChange={(e) => setCustomer(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="emergency-equipment" className={LABEL_CLASS}>
                機器名・型番
              </label>
              <input
                id="emergency-equipment"
                type="text"
                value={equipment}
                onChange={(e) => setEquipment(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="emergency-inspection" className={LABEL_CLASS}>
                作業内容
              </label>
              <input
                id="emergency-inspection"
                type="text"
                value={inspection}
                onChange={(e) => setInspection(e.target.value)}
                placeholder="例：修理 / 点検"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div>
            <span className={LABEL_CLASS}>
              担当者
              <span className="ml-2 text-base font-normal text-slate-500">
                はじめは元の予定の担当者です。変更できます
              </span>
            </span>
            {choices.length === 0 ? (
              <p className="text-lg text-slate-600">社員マスタがありません。</p>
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
          </div>

          <div>
            <label htmlFor="emergency-notes" className={LABEL_CLASS}>
              備考
            </label>
            <textarea
              id="emergency-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className={INPUT_CLASS}
            />
          </div>

          {error && (
            <p className="rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}

          {confirmCancel && (
            <div className="rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3" role="alert">
              <p className="text-lg font-bold text-red-900">
                この突発対応を取り消しますか？入力した突発対応の内容は消えます。元の予定はそのまま残ります。
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={cancelEmergency}
                  disabled={saving}
                  className="min-h-14 rounded-xl bg-red-700 px-5 text-xl font-bold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {saving ? "取り消し中…" : "突発対応を取り消す"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmCancel(false)}
                  disabled={saving}
                  className={BUTTON_CLASS}
                >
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
            disabled={saving}
            className="min-h-14 rounded-xl bg-orange-600 px-6 text-xl font-bold text-white shadow hover:bg-orange-700 disabled:opacity-60"
          >
            {saving && !confirmCancel ? "保存中…" : "保存"}
          </button>
          {!confirmCancel && (
            <button
              type="button"
              onClick={() => setConfirmCancel(true)}
              disabled={saving}
              className="min-h-14 rounded-xl border-2 border-red-300 bg-white px-5 text-xl font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              突発対応を取り消す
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
