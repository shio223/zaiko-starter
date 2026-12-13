"use client";

import { useEffect, useMemo, useState } from "react";
import { saveSchedule } from "@/lib/supabase/schedules";
import {
  SCHEDULE_ENTRY_TYPE_LABELS,
  scheduleTitle,
  type Schedule,
  type ScheduleMember,
} from "@/lib/types/schedule";
import {
  getSelectableFieldMembers,
  getSelectableScheduleMembers,
} from "@/lib/utils/schedule";

type MemberAssignDialogProps = {
  schedule: Schedule;
  members: ScheduleMember[];
  /** 同じ日の予定（ほかの行に配置済みかを表示するため） */
  daySchedules: Schedule[];
  onClose: () => void;
  onSaved: () => void;
};

const BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";

function placeLabel(schedule: Schedule): string {
  return scheduleTitle(schedule);
}

/**
 * 今日の配置から、予定の担当者だけを割り当て・変更・解除する。
 * 予定のほかの項目（日付・行き先・時刻・備考など）は読み込んだ値のまま保存する。
 */
export function MemberAssignDialog({
  schedule,
  members,
  daySchedules,
  onClose,
  onSaved,
}: MemberAssignDialogProps) {
  const [selected, setSelected] = useState<string[]>(schedule.member_ids);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isVisit = schedule.entry_type === "visit";

  // お客様先は現場作業担当者のみ。事務所勤務4名は新規選択不可（既存割当は外せる）。
  const choices = useMemo(
    () =>
      isVisit
        ? getSelectableFieldMembers(members, schedule.member_ids)
        : getSelectableScheduleMembers(members, schedule.member_ids),
    [isVisit, members, schedule.member_ids]
  );

  /** ほかの行に配置済みの人 → 行き先の名前 */
  const placedElsewhere = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const other of daySchedules) {
      if (other.id === schedule.id) {
        continue;
      }
      for (const id of other.member_ids) {
        map.set(id, [...(map.get(id) ?? []), placeLabel(other)]);
      }
    }
    return map;
  }, [daySchedules, schedule.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const toggle = (id: string) => {
    setError(null);
    setSelected((current) =>
      current.includes(id) ? current.filter((v) => v !== id) : [...current, id]
    );
  };

  const save = async () => {
    if (!isVisit && selected.length === 0) {
      setError(
        `${SCHEDULE_ENTRY_TYPE_LABELS[schedule.entry_type]}の札には1人以上必要です。札ごと消すときは予定を開いて削除してください。`
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await saveSchedule(
        {
          schedule_date: schedule.schedule_date,
          entry_type: schedule.entry_type,
          customer_name: schedule.customer_name,
          site_name: schedule.site_name,
          equipment_name: schedule.equipment_name,
          inspection_type: schedule.inspection_type,
          start_time: schedule.start_time,
          end_time: schedule.end_time,
          notes: schedule.notes,
          member_ids: selected,
        },
        schedule.id,
        { syncMembersOnly: true }
      );
      onSaved();
    } catch (err) {
      console.error("[MemberAssignDialog] save failed", err);
      setError(err instanceof Error ? err.message : "担当者を保存できませんでした。もう一度お試しください。");
      setSaving(false);
    }
  };

  const unchanged =
    selected.length === schedule.member_ids.length &&
    selected.every((id) => schedule.member_ids.includes(id));

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="member-assign-title"
      onClick={() => {
        if (!saving) {
          onClose();
        }
      }}
    >
      <div
        className="flex max-h-screen-safe w-full flex-col bg-white shadow-2xl sm:max-h-[94vh] sm:max-w-3xl sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 id="member-assign-title" className="text-2xl font-bold sm:text-3xl">
            担当者を選ぶ
          </h2>
          <p className="mt-1 break-words text-xl text-slate-700">{placeLabel(schedule)}</p>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          {choices.length === 0 ? (
            <p className="text-lg text-slate-600">社員マスタがありません。</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {choices.map((member) => {
                const on = selected.includes(member.id);
                const elsewhere = placedElsewhere.get(member.id);
                return (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => toggle(member.id)}
                    aria-pressed={on}
                    disabled={saving}
                    className={`flex min-h-16 flex-col items-center justify-center rounded-xl border-2 px-2 py-1.5 text-xl font-bold ${
                      on
                        ? "border-emerald-800 bg-emerald-700 text-white"
                        : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                    }`}
                  >
                    <span>
                      {on ? "✓ " : ""}
                      {member.name}
                    </span>
                    {elsewhere && (
                      <span
                        className={`mt-0.5 line-clamp-1 text-sm font-normal ${on ? "text-emerald-50" : "text-slate-500"}`}
                      >
                        {elsewhere.join("・")}にも配置
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {isVisit && (
            <p className="mt-3 text-base text-slate-500">
              担当者が決まっていなければ、だれも選ばずに保存できます。
            </p>
          )}
          {error && (
            <p className="mt-3 rounded-xl bg-red-100 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || unchanged}
            className="min-h-14 rounded-xl bg-emerald-700 px-6 text-xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
          >
            {saving ? "保存中…" : "保存"}
          </button>
          {isVisit && selected.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setSelected([]);
              }}
              disabled={saving}
              className={BUTTON_CLASS}
            >
              全員はずす（未定にする）
            </button>
          )}
          <button type="button" onClick={onClose} disabled={saving} className={`${BUTTON_CLASS} sm:ml-auto`}>
            キャンセル
          </button>
        </div>
      </div>
    </div>
  );
}
