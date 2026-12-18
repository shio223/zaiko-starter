"use client";

import { useEffect, useMemo, useState } from "react";
import { AssigneePickButton } from "@/components/schedule/AssigneePickButton";
import { useAssigneeRequestPeriods, useFixedOffMemberIds } from "@/components/schedule/useAssigneeRequestPeriods";
import {
  buildAssigneeDayFacts,
  confirmOffAssignment,
} from "@/lib/schedule/assignee-day-status";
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
  const requestPeriods = useAssigneeRequestPeriods(schedule.schedule_date);
  const fixedOffIds = useFixedOffMemberIds(schedule.schedule_date);
  const dayFacts = useMemo(() => {
    const sameDay = daySchedules.filter((other) => other.schedule_date === schedule.schedule_date);
    const map = new Map<string, ReturnType<typeof buildAssigneeDayFacts>>();
    for (const member of choices) {
      map.set(
        member.id,
        buildAssigneeDayFacts({
          memberId: member.id,
          schedules: sameDay,
          excludeScheduleId: schedule.id,
          requestPeriod: requestPeriods[member.id],
          fixedOff: fixedOffIds.has(member.id),
        })
      );
    }
    return map;
  }, [choices, daySchedules, requestPeriods, fixedOffIds, schedule.id, schedule.schedule_date]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const toggle = (member: ScheduleMember) => {
    setError(null);
    if (selected.includes(member.id)) {
      setSelected((current) => current.filter((id) => id !== member.id));
      return;
    }
    const facts = dayFacts.get(member.id);
    if (
      facts &&
      !confirmOffAssignment(member.name, facts.offNotes, {
        start_time: schedule.start_time,
        end_time: schedule.end_time,
      })
    ) {
      return;
    }
    setSelected((current) =>
      current.includes(member.id) ? current : [...current, member.id]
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
      className="app-modal-overlay"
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
        className="app-modal-panel sm:max-w-3xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="app-modal-header border-b border-slate-200 px-5 py-4">
          <h2 id="member-assign-title" className="text-2xl font-bold sm:text-3xl">
            担当者を選ぶ
          </h2>
          <p className="mt-1 break-words text-xl text-slate-700">{placeLabel(schedule)}</p>
        </div>

        <div className="app-modal-body px-5 py-5">
          {choices.length === 0 ? (
            <p className="text-lg text-slate-600">社員マスタがありません。</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {choices.map((member) => {
                const on = selected.includes(member.id);
                const facts = dayFacts.get(member.id);
                const elsewhere = facts?.elsewhere ?? [];
                return (
                  <AssigneePickButton
                    key={member.id}
                    name={member.name}
                    selected={on}
                    offNotes={facts?.offNotes ?? []}
                    placement={elsewhere.length > 0 ? `${elsewhere.join("・")}にも配置` : null}
                    disabled={saving}
                    onClick={() => toggle(member)}
                    selectedClassName="border-emerald-800 bg-emerald-700 text-white"
                    idleClassName="border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                    placementSelectedClassName="text-emerald-50"
                    placementIdleClassName="text-slate-500"
                  />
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

        <div className="app-modal-footer flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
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
              全員はずす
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
