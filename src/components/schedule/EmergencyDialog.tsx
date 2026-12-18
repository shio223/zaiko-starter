"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AssigneePickButton } from "@/components/schedule/AssigneePickButton";
import { useAssigneeRequestPeriods, useFixedOffMemberIds } from "@/components/schedule/useAssigneeRequestPeriods";
import {
  buildAssigneeDayFacts,
  confirmOffAssignment,
} from "@/lib/schedule/assignee-day-status";
import {
  cancelScheduleEmergency,
  createStandaloneEmergency,
  saveScheduleEmergency,
  unbeginScheduleEmergency,
} from "@/lib/supabase/schedule-emergencies";
import { CASE_OWNERS, normalizeCaseOwner } from "@/lib/schedule/case-owner";
import {
  emergencyReceivedAt,
  isoToJstDateTimeParts,
  jstDateTimePartsToIso,
  jstNowDateTimeParts,
} from "@/lib/schedule/emergency-received";
import { isEmergencyInProgress } from "@/lib/schedule/emergency-status";
import {
  scheduleTitle,
  type Schedule,
  type ScheduleEmergency,
  type ScheduleMember,
} from "@/lib/types/schedule";
import { getSelectableFieldMembers } from "@/lib/utils/schedule";

type EmergencyDialogEditProps = {
  mode?: "edit";
  emergency: ScheduleEmergency;
  /** 紐づく予定（standalone では土台。表示・案件担当の初期値に使う） */
  schedule: Schedule;
  members: ScheduleMember[];
  /** 今日の配置で開いている日 */
  assigneeDate: string;
  daySchedules: Schedule[];
  onClose: () => void;
  onChanged: () => void;
};

type EmergencyDialogCreateProps = {
  mode: "create";
  /** 今日の配置で開いている日（初期の schedule_date 候補） */
  scheduleDate: string;
  members: ScheduleMember[];
  assigneeDate: string;
  daySchedules: Schedule[];
  onClose: () => void;
  onChanged: () => void;
};

type EmergencyDialogProps = EmergencyDialogEditProps | EmergencyDialogCreateProps;

const INPUT_CLASS =
  "w-full max-w-full rounded-xl border-2 border-slate-300 bg-white px-4 py-3 text-xl focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200";
const LABEL_CLASS = "mb-2 block text-xl font-bold text-slate-800";
const BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50";

function initialReceivedParts(emergency?: ScheduleEmergency | null) {
  if (emergency) {
    return (
      isoToJstDateTimeParts(emergencyReceivedAt(emergency)) ?? jstNowDateTimeParts()
    );
  }
  return jstNowDateTimeParts();
}

/** 突発の新規／編集。新規は保存するまで DB に書かない */
export function EmergencyDialog(props: EmergencyDialogProps) {
  const isCreate = props.mode === "create";
  const emergency = isCreate ? null : props.emergency;
  const schedule = isCreate ? null : props.schedule;
  const members = props.members;
  const assigneeDate = props.assigneeDate;
  const daySchedules = props.daySchedules;
  const onClose = props.onClose;
  const onChanged = props.onChanged;

  const isStandalone = isCreate || emergency?.origin === "standalone";
  const [customer, setCustomer] = useState(emergency?.customer_name ?? "");
  const [site, setSite] = useState(emergency?.site_name ?? "");
  const [equipment, setEquipment] = useState(emergency?.equipment_name ?? "");
  const [inspection, setInspection] = useState(emergency?.inspection_type ?? "");
  const [notes, setNotes] = useState(emergency?.notes ?? "");
  const [caseOwner, setCaseOwner] = useState(
    normalizeCaseOwner(schedule?.case_owner) ?? ""
  );
  const [selected, setSelected] = useState<string[]>(emergency?.member_ids ?? []);
  const receivedInit = initialReceivedParts(emergency);
  const [receivedDate, setReceivedDate] = useState(receivedInit.date);
  const [receivedTime, setReceivedTime] = useState(receivedInit.time);
  const [saving, setSaving] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const choices = useMemo(
    () => getSelectableFieldMembers(members, emergency?.member_ids ?? []),
    [members, emergency?.member_ids]
  );
  const requestPeriods = useAssigneeRequestPeriods(assigneeDate);
  const fixedOffIds = useFixedOffMemberIds(assigneeDate);
  const dayFacts = useMemo(() => {
    const sameDay = daySchedules.filter((item) => item.schedule_date === assigneeDate);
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
      if (event.key === "Escape" && !busyRef.current) {
        onClose();
      }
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
    const receivedIso = jstDateTimePartsToIso(receivedDate, receivedTime);
    if (!receivedIso) {
      setError("受付日時を確認してください。");
      return;
    }

    if (isCreate) {
      void run(
        () =>
          createStandaloneEmergency({
            // 月間は受付日基準。フォームの受付日を土台 schedule_date に使う
            schedule_date: receivedDate,
            customer_name: customer.trim(),
            site_name: site.trim(),
            equipment_name: equipment.trim(),
            inspection_type: inspection.trim(),
            notes: notes.trim(),
            member_ids: selected,
            case_owner: normalizeCaseOwner(caseOwner),
            received_at: receivedIso,
          }).then(() => undefined),
        "突発対応を登録できませんでした。もう一度お試しください。"
      );
      return;
    }

    void run(
      () =>
        saveScheduleEmergency(emergency!.id, {
          customer_name: customer.trim(),
          site_name: site.trim(),
          equipment_name: equipment.trim(),
          inspection_type: inspection.trim(),
          notes: notes.trim(),
          member_ids: selected,
          received_at: receivedIso,
          ...(isStandalone || emergency!.origin === undefined
            ? { case_owner: normalizeCaseOwner(caseOwner) }
            : {}),
        }),
      "突発対応を保存できませんでした。もう一度お試しください。"
    );
  };

  const cancelEmergency = () => {
    if (!emergency) return;
    void run(
      () => cancelScheduleEmergency(emergency.id),
      "突発対応を取り消せませんでした。もう一度お試しください。"
    );
  };

  const unbeginEmergency = () => {
    if (!emergency) return;
    void run(
      () => unbeginScheduleEmergency(emergency.id).then(() => undefined),
      "対応開始を取り消せませんでした。もう一度お試しください。"
    );
  };

  const canUnbegin = Boolean(emergency && isEmergencyInProgress(emergency));
  const cancelWarning = isStandalone
    ? "この突発対応を取り消しますか？入力内容と土台の予定も削除されます。"
    : "この突発対応を取り消しますか？入力した突発対応の内容は消えます。元の予定はそのまま残ります。";

  const boardDateHint =
    isCreate && props.mode === "create" ? props.scheduleDate : null;
  const subtitle = isCreate
    ? `保存するまで予定は登録されません。閉じると入力内容は破棄されます。${
        boardDateHint ? `（配置の表示日：${boardDateHint}）` : ""
      }`
    : isStandalone
      ? `登録日の土台予定：${scheduleTitle(schedule!)}（内容は土台予定にも同期されます）`
      : `元の予定：${scheduleTitle(schedule!)}（元のお客様先予定は変更されません）`;

  return (
    <div
      className="app-modal-overlay"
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
        className="app-modal-panel sm:max-w-3xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="app-modal-header border-b-4 border-orange-400 bg-orange-50 px-5 py-4 sm:rounded-t-2xl">
          <h2 id="emergency-dialog-title" className="text-2xl font-bold text-orange-900 sm:text-3xl">
            {isCreate ? "突発対応を登録" : "突発対応"}
          </h2>
          <p className="mt-1 break-words text-lg text-slate-700">{subtitle}</p>
        </div>

        <div className="app-modal-body space-y-5 px-5 py-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="emergency-received-date" className={LABEL_CLASS}>
                受付日
              </label>
              <input
                id="emergency-received-date"
                type="date"
                value={receivedDate}
                onChange={(e) => {
                  setError(null);
                  setReceivedDate(e.target.value);
                }}
                disabled={saving}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="emergency-received-time" className={LABEL_CLASS}>
                受付時刻
              </label>
              <input
                id="emergency-received-time"
                type="time"
                value={receivedTime}
                onChange={(e) => {
                  setError(null);
                  setReceivedTime(e.target.value);
                }}
                disabled={saving}
                className={INPUT_CLASS}
              />
            </div>
          </div>
          <p className="text-base text-slate-600">
            受付日時は対応開始日時とは別です。繰り越し判定にも使います。
          </p>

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

          {(isStandalone || emergency?.origin === undefined) && (
            <div>
              <span className={LABEL_CLASS}>案件担当者</span>
              <p className="mb-2 text-base text-slate-600">
                現場の作業担当者とは別です。通常のお客様先と同じハンコです。
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6">
                {CASE_OWNERS.map((name) => {
                  const on = caseOwner === name;
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      disabled={saving}
                      onClick={() => setCaseOwner(on ? "" : name)}
                      className={`min-h-14 rounded-xl border-2 px-2 text-xl font-bold ${
                        on
                          ? "border-red-800 bg-red-700 text-white"
                          : "border-red-200 bg-white text-red-800 hover:bg-red-50"
                      }`}
                    >
                      {on ? "✓ " : ""}
                      {name}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-pressed={!caseOwner}
                  disabled={saving}
                  onClick={() => setCaseOwner("")}
                  className={`min-h-14 rounded-xl border-2 px-2 text-xl font-bold ${
                    !caseOwner
                      ? "border-slate-600 bg-slate-600 text-white"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  指定なし
                </button>
              </div>
            </div>
          )}

          <div>
            <span className={LABEL_CLASS}>
              担当者
              <span className="ml-2 text-base font-normal text-slate-500">
                {isCreate || isStandalone
                  ? "現場の作業担当者です（未対応のまま登録可）"
                  : "はじめは元の予定の担当者です。変更できます"}
              </span>
            </span>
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
                      selectedClassName="border-orange-700 bg-orange-500 text-white"
                      idleClassName="border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                      placementSelectedClassName="text-orange-50"
                      placementIdleClassName="text-slate-500"
                    />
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

          {confirmCancel && emergency && (
            <div className="rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3" role="alert">
              <p className="text-lg font-bold text-red-900">{cancelWarning}</p>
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

        <div className="app-modal-footer flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4">
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="min-h-14 rounded-xl bg-orange-600 px-6 text-xl font-bold text-white shadow hover:bg-orange-700 disabled:opacity-60"
          >
            {saving && !confirmCancel ? "保存中…" : isCreate ? "登録" : "保存"}
          </button>
          {canUnbegin && !confirmCancel && (
            <button
              type="button"
              onClick={unbeginEmergency}
              disabled={saving}
              className="min-h-14 rounded-xl border-2 border-orange-400 bg-white px-5 text-xl font-bold text-orange-800 hover:bg-orange-50 disabled:opacity-50"
            >
              対応開始を取り消す
            </button>
          )}
          {!isCreate && !confirmCancel && (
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
            {isCreate ? "キャンセル" : "閉じる"}
          </button>
        </div>
      </div>
    </div>
  );
}
