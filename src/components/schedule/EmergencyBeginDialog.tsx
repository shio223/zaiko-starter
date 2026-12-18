"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AssigneePickButton } from "@/components/schedule/AssigneePickButton";
import { useAssigneeRequestPeriods, useFixedOffMemberIds } from "@/components/schedule/useAssigneeRequestPeriods";
import {
  buildAssigneeDayFacts,
  confirmOffAssignment,
} from "@/lib/schedule/assignee-day-status";
import { beginScheduleEmergency } from "@/lib/supabase/schedule-emergencies";
import type { Schedule, ScheduleEmergency, ScheduleMember } from "@/lib/types/schedule";
import { getSelectableFieldMembers } from "@/lib/utils/schedule";

type EmergencyBeginDialogProps = {
  emergency: ScheduleEmergency;
  members: ScheduleMember[];
  /** 今日の配置で開いている日 */
  assigneeDate: string;
  daySchedules: Schedule[];
  onClose: () => void;
  onBegan: () => void;
};

const BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";

/** 未対応の突発を対応中にする（担当者1人以上・現場担当のみ） */
export function EmergencyBeginDialog({
  emergency,
  members,
  assigneeDate,
  daySchedules,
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
  const requestPeriods = useAssigneeRequestPeriods(assigneeDate);
  const fixedOffIds = useFixedOffMemberIds(assigneeDate);
  const dayFacts = useMemo(() => {
    const sameDay = daySchedules.filter((schedule) => schedule.schedule_date === assigneeDate);
    const map = new Map<string, ReturnType<typeof buildAssigneeDayFacts>>();
    for (const member of choices) {
      map.set(
        member.id,
        buildAssigneeDayFacts({
          memberId: member.id,
          schedules: sameDay,
          requestPeriod: requestPeriods[member.id],
          fixedOff: fixedOffIds.has(member.id),
        })
      );
    }
    return map;
  }, [assigneeDate, choices, daySchedules, requestPeriods, fixedOffIds]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
        start_time: null,
        end_time: null,
      })
    ) {
      return;
    }
    setSelected((current) =>
      current.includes(member.id) ? current : [...current, member.id]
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
                    selectedClassName="border-orange-700 bg-orange-500 text-white"
                    idleClassName="border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                    placementSelectedClassName="text-orange-50"
                    placementIdleClassName="text-slate-500"
                  />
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
