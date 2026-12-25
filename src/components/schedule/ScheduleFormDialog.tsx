"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AssigneePickButton } from "@/components/schedule/AssigneePickButton";
import { useAssigneeRequestPeriods, useFixedOffMemberIds } from "@/components/schedule/useAssigneeRequestPeriods";
import {
  deleteSchedule,
  isRedNoteSupported,
  saveSchedule,
  moveScheduleUnitToHeldWork,
  setScheduleChanged,
  setScheduleFactoryWork,
  type ScheduleSaveError,
} from "@/lib/supabase/schedules";
import { isPastScheduleDate } from "@/lib/schedule/past-delete";
import { fetchBusinessDayOverrides } from "@/lib/supabase/business-days";
import {
  INSPECTION_TYPE_PRESETS,
  SCHEDULE_ENTRY_TYPE_LABELS,
  scheduleTitle,
  type Schedule,
  type ScheduleEntryType,
  type ScheduleMember,
} from "@/lib/types/schedule";
import {
  getSelectableFieldMembers,
  getSelectableScheduleMembers,
} from "@/lib/utils/schedule";
import { formatFullDate, isValidDateKey } from "@/lib/utils/schedule-date";
import {
  buildAssigneeDayFacts,
  confirmOffAssignment,
} from "@/lib/schedule/assignee-day-status";
import { CASE_OWNERS, normalizeCaseOwner } from "@/lib/schedule/case-owner";
import {
  normalizeVisitKind,
  SCHEDULE_VISIT_KINDS,
  visitKindLabel,
  type ScheduleVisitKind,
} from "@/lib/schedule/visit-kind";
import {
  holidayDatesBetween,
  weekdayLabelJa,
  workDatesBetween,
  type BusinessDayOverridesMap,
} from "@/lib/schedule/business-days";
import {
  getEquipmentUnits,
  legacyDualFromUnits,
  MAX_EQUIPMENT_UNITS,
  normalizeEquipmentUnits,
} from "@/lib/schedule/equipment-units";
import type { ScheduleEquipmentUnit } from "@/lib/types/schedule";

type EquipmentUnitForm = {
  equipment_name: string;
  machine_number: string;
  facility_name: string;
  inspection_type: string;
  separateMembers: boolean;
  member_ids: string[];
  machine_key?: string;
  schedule_changed: boolean;
  schedule_changed_reason: string;
};

function emptyUnitForm(): EquipmentUnitForm {
  return {
    equipment_name: "",
    machine_number: "",
    facility_name: "",
    inspection_type: "",
    separateMembers: false,
    member_ids: [],
    schedule_changed: false,
    schedule_changed_reason: "",
  };
}

function toUnitForms(
  units: ScheduleEquipmentUnit[]
): EquipmentUnitForm[] {
  const list = units.length > 0 ? units : [{ unit_index: 1, equipment_name: "", machine_number: "", facility_name: "", inspection_type: "", member_ids: [] }];
  return list.map((unit, index) => ({
    equipment_name: unit.equipment_name,
    machine_number: unit.machine_number ?? "",
    facility_name: unit.facility_name ?? "",
    inspection_type: unit.inspection_type,
    separateMembers: index > 0 && unit.member_ids.length > 0,
    member_ids: unit.member_ids,
    schedule_changed: Boolean(unit.schedule_changed),
    schedule_changed_reason: unit.schedule_changed ? String(unit.schedule_changed_reason ?? "") : "",
    ...(unit.machine_key ? { machine_key: unit.machine_key } : {}),
  }));
}

/** 紙スキャン OCR から渡す新規予定の初期値（編集時は使わない） */
export type ScheduleOcrFormDraft = {
  schedule_date: string;
  customer_name: string;
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  member_ids: string[];
  /** HH:MM。未読み取りは空文字 */
  start_time?: string;
  /** HH:MM。未読み取りは空文字 */
  end_time?: string;
  notes?: string;
  /** 赤文字メモ（「3日目/3日」など） */
  red_note?: string;
  /** 案件担当者。OCR では自動確定しない（空＝指定なし） */
  case_owner?: string | null;
  /** 年を月間予定から補完した */
  dateYearAssumed?: boolean;
  /** 日付が未確定（利用者が日付を選ぶまで保存不可） */
  dateMissing?: boolean;
  /** 紙スキャン確認で利用者が選んだ複数日・機器台数（OCR 自動確定ではない） */
  multi_day?: boolean;
  series_start?: string;
  series_end?: string;
  include_holiday_dates?: string[];
  equipment_name_2?: string;
  inspection_type_2?: string;
  equipment2_member_ids?: string[];
  equipment_units?: ScheduleEquipmentUnit[];
  /** 仮予定。コピー貼り付け時だけ使う */
  is_tentative?: boolean;
  /** 残。コピー貼り付けでも引き継ぐ */
  is_remaining?: boolean;
  preferred_month?: number | null;
  parts_waiting?: boolean;
  /** チケットコピー。紙スキャンの案内は出さない */
  copied?: boolean;
  visit_kind?: ScheduleVisitKind;
};
export type ScheduleDialogTarget = {
  /** 編集する予定（新規のときは undefined） */
  schedule?: Schedule;
  /** 新規のときの初期日付 */
  date: string;
  /** 新規のときの初期の種類 */
  entryType?: ScheduleEntryType;
  /** お客様先の種別。納品・巡回は visit のまま種別だけ分ける */
  visitKind?: ScheduleVisitKind;
  /** OCR からの初期値（優先度: 編集データ > OCR > 通常の新規） */
  ocrDraft?: ScheduleOcrFormDraft;
};

type ScheduleFormDialogProps = {
  target: ScheduleDialogTarget;
  members: ScheduleMember[];
  /** 画面で読み込み済みの予定（同じ日にすでに配置されている人の表示に使う） */
  loadedSchedules: Schedule[];
  onClose: () => void;
  onSaved: () => void;
  /** 閲覧専用（入力・保存・削除不可） */
  readOnly?: boolean;
  /** 既存チケットをコピーする（保存しない） */
  onCopyTicket?: (schedule: Schedule) => void;
  /** コピー済みなら、詳細画面から日付を選んで貼り付けできる */
  copyReady?: boolean;
  onPasteTicket?: (date: string) => void;
  /** 保留工事。日付なしで保存し、カレンダーには入れない */
  heldMode?: boolean;
  onSaveHeld?: (input: import("@/lib/schedule/held-work").HeldWorkInput) => Promise<void>;
  onDeleteHeld?: () => Promise<void>;
  /** 売上完の保存・解除。解除の確認は呼び出し側 */
  onToggleSales?: (schedule: Schedule) => void;
  onToggleSalesNone?: (schedule: Schedule) => void;
  /** 工場作業の切り替え後に、開いたまま一覧を更新する */
  onFactoryChanged?: () => void;
};

const ENTRY_TYPE_BUTTON_CLASSES: Record<ScheduleEntryType, { on: string; off: string }> = {
  visit: {
    on: "border-blue-700 bg-blue-700 text-white",
    off: "border-blue-300 bg-white text-blue-800",
  },
  office: {
    on: "border-emerald-700 bg-emerald-700 text-white",
    off: "border-emerald-300 bg-white text-emerald-800",
  },
  off: {
    on: "border-slate-600 bg-slate-600 text-white",
    off: "border-slate-300 bg-white text-slate-700",
  },
  exam: {
    on: "border-violet-700 bg-violet-600 text-white",
    off: "border-violet-300 bg-white text-violet-800",
  },
  training: {
    on: "border-sky-700 bg-sky-600 text-white",
    off: "border-sky-300 bg-white text-sky-800",
  },
  other: {
    on: "border-amber-700 bg-amber-600 text-white",
    off: "border-amber-300 bg-white text-amber-900",
  },
};

const INPUT_CLASS =
  "w-full max-w-full rounded-xl border-2 border-slate-300 bg-white px-4 py-3 text-xl focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200";
const LABEL_CLASS = "mb-2 block text-xl font-bold text-slate-800";
const SECTION_CLASS = "rounded-2xl border-2 border-slate-200 bg-slate-50/80 p-4 space-y-4";

/** 予定の追加・編集（今日の配置・月間予定で共用） */
export function ScheduleFormDialog({
  target,
  members,
  loadedSchedules,
  onClose,
  onSaved,
  readOnly = false,
  onCopyTicket,
  copyReady = false,
  onPasteTicket,
  heldMode = false,
  onSaveHeld,
  onDeleteHeld,
  onToggleSales,
  onToggleSalesNone,
  onFactoryChanged,
}: ScheduleFormDialogProps) {
  const editing = target.schedule;
  const ocr = !editing ? target.ocrDraft : undefined;

  const [entryType, setEntryType] = useState<ScheduleEntryType>(
    editing?.entry_type ?? target.entryType ?? "visit"
  );
  const [visitKind, setVisitKind] = useState<ScheduleVisitKind>(
    normalizeVisitKind(editing?.visit_kind ?? target.visitKind ?? ocr?.visit_kind)
  );
  const editingMulti = Boolean(editing?.series_id && (editing.series_length ?? 1) > 1);
  const ocrMulti = Boolean(ocr?.multi_day);
  const [multiDay, setMultiDay] = useState(editingMulti || ocrMulti);
  const [date, setDate] = useState(
    editing?.schedule_date ?? (ocr?.schedule_date || (ocr?.dateMissing ? "" : target.date))
  );
  const [startDate, setStartDate] = useState(
    editingMulti
      ? editing?.series_start ?? editing?.schedule_date ?? target.date
      : ocrMulti
        ? ocr?.series_start ?? ocr?.schedule_date ?? target.date
        : editing?.schedule_date ?? (ocr?.schedule_date || target.date)
  );
  const [endDate, setEndDate] = useState(
    editingMulti
      ? editing?.series_end ?? editing?.schedule_date ?? target.date
      : ocrMulti
        ? ocr?.series_end ?? ocr?.schedule_date ?? target.date
        : editing?.schedule_date ?? (ocr?.schedule_date || target.date)
  );
  const [tentative, setTentative] = useState(
    Boolean(editing?.is_tentative || (!editing && ocr?.is_tentative))
  );
  const [remaining, setRemaining] = useState(
    Boolean(editing?.is_remaining || (!editing && ocr?.is_remaining))
  );
  const [preferredMonth, setPreferredMonth] = useState<number | "">(
    editing?.preferred_month ?? ocr?.preferred_month ?? ""
  );
  const [partsWaiting, setPartsWaiting] = useState(
    Boolean(editing?.parts_waiting || (!editing && ocr?.parts_waiting))
  );
  const [factoryWork, setFactoryWork] = useState(Boolean(editing?.is_factory_work));
  const [factoryBusy, setFactoryBusy] = useState(false);
  const [scheduleChanged, setScheduleChangedState] = useState(Boolean(editing?.schedule_changed));
  const [scheduleChangedReason, setScheduleChangedReason] = useState(
    editing?.schedule_changed_reason ?? ""
  );
  const [changedBusy, setChangedBusy] = useState(false);
  const [changedDialogOpen, setChangedDialogOpen] = useState(false);
  const [changedUnitIndex, setChangedUnitIndex] = useState<number | null>(null);
  const [changedReasonDraft, setChangedReasonDraft] = useState(editing?.schedule_changed_reason ?? "");
  const [holdConfirmOpen, setHoldConfirmOpen] = useState(false);
  const [holdBusy, setHoldBusy] = useState(false);
  const [pasteDate, setPasteDate] = useState(target.date);
  const [caseOwner, setCaseOwner] = useState(
    normalizeCaseOwner(editing?.case_owner ?? ocr?.case_owner) ?? ""
  );
  const [siteName, setSiteName] = useState(editing?.site_name ?? ocr?.site_name ?? "");
  const [customerName, setCustomerName] = useState(
    editing?.customer_name ?? ocr?.customer_name ?? ""
  );
  const [equipmentUnits, setEquipmentUnits] = useState<EquipmentUnitForm[]>(() => {
    if (editing) return toUnitForms(getEquipmentUnits(editing));
    if (ocr?.equipment_units?.length) return toUnitForms(normalizeEquipmentUnits(ocr.equipment_units));
    const initialKind = normalizeVisitKind(target.visitKind ?? ocr?.visit_kind);
    const first: EquipmentUnitForm = {
      equipment_name: ocr?.equipment_name ?? "",
      machine_number: "",
      facility_name: "",
      inspection_type:
        ocr?.inspection_type ??
        (initialKind === "delivery" ? "納品" : initialKind === "patrol" ? "巡回" : ""),
      separateMembers: false,
      member_ids: [],
      schedule_changed: false,
      schedule_changed_reason: "",
    };
    if (ocr?.equipment_name_2?.trim()) {
      return [
        first,
        {
          equipment_name: ocr.equipment_name_2,
          machine_number: "",
          facility_name: "",
          inspection_type: ocr.inspection_type_2 ?? "",
          separateMembers: Boolean(ocr.equipment2_member_ids?.length),
          member_ids: ocr.equipment2_member_ids ?? [],
          schedule_changed: false,
          schedule_changed_reason: "",
        },
      ];
    }
    return [first];
  });
  const [includeHolidayDates, setIncludeHolidayDates] = useState<string[]>(
    ocr?.include_holiday_dates ?? []
  );
  const [overrides, setOverrides] = useState<BusinessDayOverridesMap>({});
  const [startTime, setStartTime] = useState(
    editing?.start_time ?? ocr?.start_time ?? ""
  );
  const [endTime, setEndTime] = useState(editing?.end_time ?? ocr?.end_time ?? "");
  const [notes, setNotes] = useState(editing?.notes ?? ocr?.notes ?? "");
  const [redNote, setRedNote] = useState(editing?.red_note ?? ocr?.red_note ?? "");
  /** 赤文字メモの欄を使えるか（022 適用前は備考に含めて保存するため、欄を出さない） */
  const [redSupported, setRedSupported] = useState<boolean | null>(null);
  const savingRef = useRef(false);
  const [memberIds, setMemberIds] = useState<string[]>(
    editing?.member_ids ?? ocr?.member_ids ?? []
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 複数日の途中失敗後、再試行で同じシリーズを更新して重複登録を防ぐ */
  const [partialSeriesId, setPartialSeriesId] = useState<string | null>(null);
  const fromOcr = Boolean(ocr);

  useEffect(() => {
    let active = true;
    isRedNoteSupported()
      .then((supported) => active && setRedSupported(supported))
      .catch(() => active && setRedSupported(null));
    return () => {
      active = false;
    };
  }, []);

  const rangeStart = multiDay ? startDate : date;
  const rangeEnd = multiDay ? endDate : date;

  useEffect(() => {
    if (!isValidDateKey(rangeStart) || !isValidDateKey(rangeEnd) || rangeEnd < rangeStart) {
      return;
    }
    let active = true;
    fetchBusinessDayOverrides(rangeStart, rangeEnd)
      .then((result) => {
        if (active) setOverrides(result.overrides);
      })
      .catch(() => {
        if (active) setOverrides({});
      });
    return () => {
      active = false;
    };
  }, [rangeStart, rangeEnd]);

  const workPreview = useMemo(() => {
    if (!multiDay || !isValidDateKey(startDate) || !isValidDateKey(endDate) || endDate < startDate) {
      return { workDates: [] as string[], holidays: [] as string[] };
    }
    const holidays = holidayDatesBetween(startDate, endDate, overrides);
    const workDates = workDatesBetween(startDate, endDate, overrides, includeHolidayDates) ?? [];
    return { workDates, holidays };
  }, [multiDay, startDate, endDate, overrides, includeHolidayDates]);

  useEffect(() => {
    setIncludeHolidayDates((current) => {
      const next = current.filter((day) => workPreview.holidays.includes(day));
      if (next.length === current.length && next.every((day, index) => day === current[index])) {
        return current;
      }
      return next;
    });
  }, [workPreview.holidays]);

  // 入力を直したら、前回の入力エラー表示は消す
  useEffect(() => {
    setError(null);
  }, [entryType, date, siteName, customerName, memberIds, startTime, endTime]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        if (changedDialogOpen) {
          setChangedDialogOpen(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, changedDialogOpen, onClose]);

  // お客様先は現場作業担当者のみ（事務所勤務4名は除外。既存割当は外せるよう残す）。
  // 事務所・休みなどは従来どおり全員から選べる。
  const selectableMembers = useMemo(
    () =>
      entryType === "visit"
        ? getSelectableFieldMembers(members, memberIds)
        : getSelectableScheduleMembers(members, memberIds),
    [entryType, members, memberIds]
  );
  const requestPeriods = useAssigneeRequestPeriods(date);
  const fixedOffIds = useFixedOffMemberIds(date);
  const assigneeFacts = useMemo(() => {
    const sameDay = loadedSchedules.filter((schedule) => schedule.schedule_date === date);
    const map = new Map<string, ReturnType<typeof buildAssigneeDayFacts>>();
    for (const member of members) {
      map.set(
        member.id,
        buildAssigneeDayFacts({
          memberId: member.id,
          schedules: sameDay,
          excludeScheduleId: editing?.id,
          requestPeriod: requestPeriods[member.id],
          fixedOff: fixedOffIds.has(member.id),
        })
      );
    }
    return map;
  }, [loadedSchedules, date, editing?.id, members, requestPeriods, fixedOffIds]);

  const acceptMember = (memberId: string) => {
    const member = members.find((item) => item.id === memberId);
    const facts = assigneeFacts.get(memberId);
    if (!member || !facts) return true;
    return confirmOffAssignment(member.name, facts.offNotes, {
      start_time: startTime || null,
      end_time: endTime || null,
    });
  };

  const toggleMember = (memberId: string) => {
    if (memberIds.includes(memberId)) {
      setMemberIds((current) => current.filter((id) => id !== memberId));
      return;
    }
    if (!acceptMember(memberId)) return;
    setMemberIds((current) =>
      current.includes(memberId) ? current : [...current, memberId]
    );
  };

  const updateUnit = (index: number, patch: Partial<EquipmentUnitForm>) => {
    setEquipmentUnits((current) =>
      current.map((unit, i) => (i === index ? { ...unit, ...patch } : unit))
    );
  };

  const toggleUnitMember = (index: number, memberId: string) => {
    const currentIds = equipmentUnits[index]?.member_ids ?? [];
    if (!currentIds.includes(memberId) && !acceptMember(memberId)) return;
    setEquipmentUnits((current) =>
      current.map((unit, i) => {
        if (i !== index) return unit;
        const next = unit.member_ids.includes(memberId)
          ? unit.member_ids.filter((id) => id !== memberId)
          : [...unit.member_ids, memberId];
        return { ...unit, member_ids: next };
      })
    );
  };

  const addEquipmentUnit = () => {
    setEquipmentUnits((current) => {
      if (current.length >= MAX_EQUIPMENT_UNITS) return current;
      return [
        ...current,
        emptyUnitForm(),
      ];
    });
  };

  const removeEquipmentUnit = (index: number) => {
    setEquipmentUnits((current) => {
      if (index < 0 || index >= current.length) return current;
      const next = current.filter((_, i) => i !== index);
      return next.length > 0 ? next : [emptyUnitForm()];
    });
  };

  const toggleIncludeHoliday = (day: string) => {
    setIncludeHolidayDates((current) =>
      current.includes(day) ? current.filter((item) => item !== day) : [...current, day]
    );
  };

  const validate = (): string | null => {
    if (heldMode) {
      if (entryType === "visit" && !siteName.trim() && !customerName.trim()) {
        return "出頭先または依頼者を入力してください。";
      }
    } else if (multiDay) {
      if (!isValidDateKey(startDate) || !isValidDateKey(endDate)) {
        return "開始日と終了日を選んでください。";
      }
      if (endDate < startDate) {
        return "終了日は開始日以降にしてください。";
      }
      if (workPreview.workDates.length === 0) {
        return "期間内に作業日がありません。休日を作業日に含めるか、期間を見直してください。";
      }
      if (workPreview.workDates.length > 31) {
        return "作業日は31日以内にしてください。";
      }
    } else if (!isValidDateKey(date)) {
      return "日付を選んでください。";
    }
    if (entryType === "visit" && !siteName.trim() && !customerName.trim()) {
      return "出頭先または依頼者を入力してください。";
    }
    if (entryType === "other" && !customerName.trim()) {
      return "項目名を入力してください。";
    }
    if (entryType === "visit") {
      for (let i = 1; i < equipmentUnits.length; i += 1) {
        if (!equipmentUnits[i].equipment_name.trim()) {
          return `${i + 1}台目の機器名を入力するか、その機器を削除してください。`;
        }
      }
    }
    if (entryType !== "visit" && memberIds.length === 0) {
      return entryType === "other"
        ? "担当者・参加者を選んでください。"
        : `${SCHEDULE_ENTRY_TYPE_LABELS[entryType]}の人を選んでください。`;
    }
    if (startTime && endTime && endTime < startTime) {
      return "終わりの時刻は、始まりの時刻より後にしてください。";
    }
    return null;
  };

  const openChangedDialog = (unitIndex: number) => {
    if (readOnly || heldMode || changedBusy || !editing) return;
    const unit = equipmentUnits[unitIndex];
    setChangedUnitIndex(unitIndex);
    setChangedReasonDraft(unit?.schedule_changed_reason ?? "");
    setHoldConfirmOpen(false);
    setChangedDialogOpen(true);
  };

  const saveScheduleChanged = async (next: boolean, reason: string) => {
    if (readOnly || heldMode || changedBusy || !editing || changedUnitIndex == null) return;
    const unit = equipmentUnits[changedUnitIndex];
    if (!unit) return;
    setChangedBusy(true);
    setError(null);
    try {
      const saved = await setScheduleChanged(editing.id, next, reason, {
        machine_key: unit.machine_key,
        unit_index: changedUnitIndex + 1,
      });
      setScheduleChangedState(saved.schedule_changed);
      setScheduleChangedReason(saved.schedule_changed_reason);
      setEquipmentUnits((current) =>
        current.map((item, index) =>
          index === changedUnitIndex
            ? {
                ...item,
                schedule_changed: next,
                schedule_changed_reason: next ? reason.trim() : "",
              }
            : item
        )
      );
      setChangedDialogOpen(false);
      setChangedUnitIndex(null);
      onFactoryChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "予定変更を更新できませんでした。");
    } finally {
      setChangedBusy(false);
    }
  };

  const moveChangedUnitToHeld = async () => {
    if (readOnly || heldMode || holdBusy || !editing || changedUnitIndex == null) return;
    const unit = equipmentUnits[changedUnitIndex];
    if (!unit?.machine_key) {
      setError("保存済みの機器だけ保留工事へ移せます。");
      return;
    }
    if (isPastScheduleDate(editing.schedule_date)) {
      setError("昨日以前の予定は削除できません。");
      return;
    }
    setHoldBusy(true);
    setError(null);
    try {
      const reason = changedReasonDraft.trim();
      // 予定変更ポップアップからの保留移動は、確定前でもフラグを引き継ぐ。理由が空でもフラグは残す。
      await moveScheduleUnitToHeldWork(editing.id, unit.machine_key, {
        schedule_changed: true,
        schedule_changed_reason: reason,
      });
      setHoldConfirmOpen(false);
      setChangedDialogOpen(false);
      setChangedUnitIndex(null);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保留工事へ移せませんでした。");
    } finally {
      setHoldBusy(false);
    }
  };

  const toggleFactoryWork = async () => {
    if (readOnly || heldMode || factoryBusy || !editing || editing.entry_type !== "visit") return;
    const next = !factoryWork;
    setFactoryBusy(true);
    setError(null);
    try {
      const saved = await setScheduleFactoryWork(editing.id, next);
      setFactoryWork(saved.is_factory_work);
      onFactoryChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "工場作業を更新できませんでした。");
    } finally {
      setFactoryBusy(false);
    }
  };

  const handleSave = async () => {
    if (readOnly) return;
    if (savingRef.current) {
      return; // 連打による二重保存を防ぐ
    }
    const message = validate();
    if (message) {
      setError(message);
      return;
    }

    const isVisit = entryType === "visit";
    const isOther = entryType === "other";
    const blankNewVisitSeries = isVisit && multiDay && !editing && !heldMode;
    const unitsPayload = isVisit
      ? normalizeEquipmentUnits(
          equipmentUnits.map((unit) => ({
            equipment_name: unit.equipment_name,
            machine_number: unit.machine_number,
            facility_name: unit.facility_name,
            inspection_type: unit.inspection_type,
            member_ids: blankNewVisitSeries || !unit.separateMembers ? [] : unit.member_ids,
            schedule_changed: unit.schedule_changed,
            schedule_changed_reason: unit.schedule_changed ? unit.schedule_changed_reason : "",
            ...(editing && unit.machine_key ? { machine_key: unit.machine_key } : {}),
          }))
        )
      : [];
    const legacy = legacyDualFromUnits(unitsPayload);
    savingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (heldMode) {
        if (!onSaveHeld) throw new Error("保存できませんでした。");
        await onSaveHeld({
          customer_name: customerName.trim(),
          site_name: siteName.trim(),
          notes: notes.trim(),
          red_note: redNote.trim(),
          case_owner: normalizeCaseOwner(caseOwner),
          is_tentative: tentative,
          is_remaining: remaining,
          preferred_month: preferredMonth === "" ? null : preferredMonth,
          parts_waiting: partsWaiting,
          member_ids: memberIds,
          equipment_units: unitsPayload,
        });
        onSaved();
        return;
      }
      await saveSchedule(
        {
          schedule_date: multiDay ? startDate : date,
          is_tentative: tentative,
          is_remaining: remaining,
          series_start: multiDay ? startDate : date,
          series_end: multiDay ? endDate : date,
          entry_type: entryType,
          visit_kind: isVisit ? visitKind : "customer",
          // その他の項目名は customer_name に保存（027）
          customer_name: isVisit || isOther ? customerName.trim() : "",
          site_name: isVisit ? siteName.trim() : "",
          equipment_name: isVisit ? legacy.equipment_name : "",
          inspection_type: isVisit ? legacy.inspection_type : "",
          equipment_name_2: isVisit ? legacy.equipment_name_2 : "",
          inspection_type_2: isVisit ? legacy.inspection_type_2 : "",
          equipment2_member_ids: isVisit ? legacy.equipment2_member_ids : [],
          equipment_units: isVisit ? unitsPayload : [],
          include_holiday_dates: multiDay ? includeHolidayDates : [],
          start_time: startTime || null,
          end_time: endTime || null,
          notes: notes.trim(),
          // 赤文字メモの欄が無い（022 適用前）ときは、紙スキャンの赤文字だけ備考に含めて保存する
          red_note: redSupported ? (isVisit ? redNote.trim() : "") : !editing && redNote.trim() ? redNote.trim() : undefined,
          member_ids: blankNewVisitSeries ? [] : memberIds,
          case_owner: normalizeCaseOwner(caseOwner),
        },
        editing?.id ?? partialSeriesId ?? undefined
      );
      setPartialSeriesId(null);
      onSaved();
    } catch (err) {
      const saveErr = err as ScheduleSaveError;
      if (typeof saveErr.partialId === "string" && saveErr.partialId) {
        setPartialSeriesId(saveErr.partialId);
      }
      setError(err instanceof Error ? err.message : "保存できませんでした。");
      setBusy(false);
      savingRef.current = false;
    }
  };

  const handleDelete = async () => {
    if (readOnly || !editing) {
      return;
    }
    if (heldMode && onDeleteHeld) {
      if (!window.confirm("この保留工事を削除しますか？")) return;
      setBusy(true);
      setError(null);
      try {
        await onDeleteHeld();
        onSaved();
      } catch (err) {
        setError(err instanceof Error ? err.message : "消せませんでした。");
        setBusy(false);
      }
      return;
    }
    if (isPastScheduleDate(editing.schedule_date)) {
      setError("昨日以前の予定は削除できません。");
      return;
    }
    const seriesDelete = Boolean(editing.series_id && (editing.series_length ?? 1) > 1);
    const confirmText = seriesDelete
      ? `「${scheduleTitle(editing)}」の複数日の予定から、今日と未来の日だけ消します。昨日以前の日は残します。よろしいですか？`
      : `「${scheduleTitle(editing)}」の予定を消します。よろしいですか？`;
    if (!window.confirm(confirmText)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await deleteSchedule(editing.id);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "消せませんでした。");
      setBusy(false);
    }
  };

  return (
    <div
      className="app-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="schedule-dialog-title"
    >
      <div className="app-modal-panel sm:max-w-3xl">
        <div className="app-modal-header flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 id="schedule-dialog-title" className="text-2xl font-bold sm:text-3xl">
            {heldMode ? (editing ? "保留工事を直す" : "保留工事を追加") : readOnly ? "予定の詳細" : editing ? "予定を見る・直す" : "予定を追加"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="min-h-14 rounded-xl border-2 border-slate-300 px-5 text-xl font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            閉じる
          </button>
        </div>

        {/* fieldset はスクロール容器にしない（Windows / Edge で flex+overflow が効かないため） */}
        <div className="app-modal-body px-4 py-4 sm:px-5 sm:py-5">
        <fieldset
          disabled={readOnly}
          className="m-0 min-w-0 space-y-5 border-0 p-0 disabled:opacity-100"
        >
          {readOnly && (
            <p className="rounded-xl bg-slate-100 px-4 py-3 text-lg font-bold text-slate-700">
              閲覧専用のため、内容の変更はできません。
            </p>
          )}
          {editing?.source_type === "maintenance" && (
            <p className="rounded-xl bg-amber-100 px-4 py-3 text-lg text-amber-900">
              この予定は保守管理システムから作られた予定です。
            </p>
          )}

          {!readOnly && editing?.entry_type === "visit" && !editing.display_only && (onCopyTicket || onToggleSales || onToggleSalesNone) && (
            <div className="rounded-xl border-2 border-blue-200 bg-blue-50 px-4 py-3">
              <div className="flex flex-wrap gap-2">
              {onCopyTicket && (
              <button
                type="button"
                onClick={() => onCopyTicket(editing)}
                className="min-h-12 rounded-xl border-2 border-blue-700 bg-white px-4 text-lg font-bold text-blue-800"
              >
                この予定をコピー
              </button>
              )}
              {onToggleSales && (
                <button
                  type="button"
                  onClick={() => onToggleSales(editing)}
                  className={`min-h-12 rounded-xl border-2 px-4 text-lg font-bold ${
                    editing.sales_completed
                      ? "border-red-700 bg-red-600 text-white"
                      : "border-red-600 bg-white text-red-700"
                  }`}
                >
                  {editing.sales_completed ? "売上完を解除" : "売上完"}
                </button>
              )}
              {onToggleSalesNone && (
                <button
                  type="button"
                  onClick={() => onToggleSalesNone(editing)}
                  className={`min-h-12 rounded-xl border-2 px-4 text-lg font-bold ${
                    editing.sales_none
                      ? "border-blue-800 bg-blue-600 text-white"
                      : "border-blue-600 bg-white text-blue-700"
                  }`}
                >
                  {editing.sales_none ? "売上なしを解除" : "売上なし"}
                </button>
              )}
              </div>
              {onCopyTicket && copyReady && onPasteTicket && (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className="block text-base font-bold text-slate-800">
                    コピー先の日付
                    <input
                      type="date"
                      value={pasteDate}
                      onChange={(event) => setPasteDate(event.target.value)}
                      className="mt-1 block rounded-lg border-2 border-slate-300 px-3 py-2 text-lg"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={!isValidDateKey(pasteDate)}
                    onClick={() => onPasteTicket(pasteDate)}
                    className="min-h-12 rounded-xl border-2 border-blue-700 bg-blue-700 px-4 text-lg font-bold text-white disabled:opacity-50"
                  >
                    この日に貼り付け
                  </button>
                </div>
              )}
            </div>
          )}

          {fromOcr && ocr?.copied && (
            <p className="rounded-xl border-2 border-blue-300 bg-blue-50 px-4 py-3 text-lg font-bold text-blue-950">
              コピーした内容です。担当者は空欄です。保存するまで登録されません。
            </p>
          )}

          {fromOcr && !ocr?.copied && (
            <p className="rounded-xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 text-lg text-emerald-950">
              紙の読み取り結果を反映しています。内容を確認してから「保存する」を押してください。
              {ocr?.dateYearAssumed && (
                <span className="mt-1 block font-bold">
                  ※ 日付の年は表示中の月間予定から補完しています。正しい年か確認してください。
                </span>
              )}
              {(ocr?.dateMissing || !isValidDateKey(date)) && (
                <span className="mt-1 block font-bold text-red-700">
                  ※ 日付が未確認です。日付を選ぶまで保存できません。
                </span>
              )}
            </p>
          )}

          <div className={SECTION_CLASS}>
            {!heldMode && (
            <section>
              <span className={LABEL_CLASS}>予定区分</span>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-3 md:grid-cols-6">
                {(Object.keys(SCHEDULE_ENTRY_TYPE_LABELS) as ScheduleEntryType[])
                  .filter((type) => type !== "off" || editing?.entry_type === "off" || entryType === "off")
                  .map((type) => {
                  const selected = entryType === type;
                  const colors = ENTRY_TYPE_BUTTON_CLASSES[type];
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => {
                        setEntryType(type);
                        if (type !== "visit") setVisitKind("customer");
                      }}
                      aria-pressed={selected}
                      className={`min-h-14 rounded-xl border-2 text-xl font-bold sm:min-h-16 sm:text-xl ${selected ? colors.on : colors.off}`}
                    >
                      {SCHEDULE_ENTRY_TYPE_LABELS[type]}
                    </button>
                  );
                })}
              </div>
              {entryType === "visit" && (
                <div className="mt-3 grid grid-cols-3 gap-2">
                  {SCHEDULE_VISIT_KINDS.map((kind) => {
                    const selected = visitKind === kind;
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setVisitKind(kind)}
                        aria-pressed={selected}
                        className={`min-h-12 rounded-xl border-2 text-lg font-bold ${
                          selected
                            ? "border-sky-800 bg-sky-800 text-white"
                            : "border-sky-300 bg-white text-sky-900"
                        }`}
                      >
                        {visitKindLabel(kind)}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
            )}

            <section>
              <span className={LABEL_CLASS}>{heldMode ? "仮・残" : "予定の期間"}</span>
              {heldMode && (
                <p className="mb-3 text-base font-bold text-slate-700">
                  日付は空のまま保存できます。カレンダーへ出すときは、一覧の「日程を確定」を使います。
                </p>
              )}
              <div className="mb-3 flex flex-wrap gap-2">
                {!heldMode && (
                <>
                <button
                  type="button"
                  aria-pressed={!multiDay}
                  onClick={() => {
                    setMultiDay(false);
                    if (isValidDateKey(startDate)) setDate(startDate);
                  }}
                  className={`min-h-14 rounded-xl border-2 px-5 text-xl font-bold ${
                    !multiDay
                      ? "border-sky-800 bg-sky-800 text-white"
                      : "border-sky-300 bg-white text-sky-900"
                  }`}
                >
                  1日予定
                </button>
                <button
                  type="button"
                  aria-pressed={multiDay}
                  onClick={() => {
                    setMultiDay(true);
                    const base = isValidDateKey(date) ? date : startDate;
                    setStartDate(base);
                    if (!isValidDateKey(endDate) || endDate < base) setEndDate(base);
                  }}
                  className={`min-h-14 rounded-xl border-2 px-5 text-xl font-bold ${
                    multiDay
                      ? "border-sky-800 bg-sky-800 text-white"
                      : "border-sky-300 bg-white text-sky-900"
                  }`}
                >
                  複数日予定
                </button>
                </>
                )}
                {multiDay && !editing && !heldMode && (
                  <p className="w-full text-base font-bold text-slate-700">
                    1日目の作業内容を、期間のすべての日に引き継ぎます。登録後は日ごとに変更できます。
                  </p>
                )}
                {editingMulti && editing && (
                  <p className="w-full text-base font-bold text-slate-700">
                    {formatFullDate(editing.schedule_date)}の作業内容です。この日の作業内容と担当者だけを保存します。他の日の作業内容、担当者、色、つながりは変わりません。
                  </p>
                )}
                <button
                  type="button"
                  aria-pressed={tentative}
                  onClick={() => setTentative((current) => !current)}
                  className={`min-h-14 rounded-xl border-2 px-5 text-xl font-bold ${
                    tentative
                      ? "border-slate-600 bg-slate-600 text-white"
                      : "border-slate-400 bg-white text-slate-800"
                  }`}
                >
                  仮
                </button>
                <button
                  type="button"
                  aria-pressed={remaining}
                  onClick={() => setRemaining((current) => !current)}
                  className={`min-h-14 rounded-xl border-2 px-5 text-xl font-bold ${
                    remaining
                      ? "border-red-700 bg-red-600 text-white"
                      : "border-red-400 bg-white text-red-800"
                  }`}
                >
                  残
                </button>
                <span className="self-center text-lg font-bold text-slate-700">
                  {tentative ? "仮" : "仮なし"}
                  {remaining ? "・残" : ""}
                </span>
              </div>
              {heldMode && (
                <div className="mb-3 flex flex-wrap items-end gap-3">
                  <label className="block">
                    <span className="mb-2 block text-xl font-bold text-slate-800">希望月</span>
                    <select
                      value={preferredMonth}
                      onChange={(event) =>
                        setPreferredMonth(event.target.value ? Number(event.target.value) : "")
                      }
                      className="min-h-14 rounded-xl border-2 border-slate-300 px-3 text-xl"
                    >
                      <option value="">指定なし</option>
                      {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => (
                        <option key={month} value={month}>
                          {month}月
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex min-h-14 items-center gap-2 text-xl font-bold text-slate-800">
                    <input
                      type="checkbox"
                      checked={partsWaiting}
                      onChange={(event) => setPartsWaiting(event.target.checked)}
                      className="h-6 w-6"
                    />
                    部品待ち
                  </label>
                </div>
              )}
              {heldMode ? null : multiDay ? (
                <div className="flex flex-wrap items-end gap-3">
                  <label htmlFor="schedule-start-date" className="block">
                    <span className="mb-2 block text-xl font-bold text-slate-800">開始日</span>
                    <input
                      id="schedule-start-date"
                      type="date"
                      value={startDate}
                      disabled={Boolean(editing && isPastScheduleDate(editing.schedule_date))}
                      onChange={(event) => {
                        const next = event.target.value;
                        setStartDate(next);
                        setDate(next);
                        if (isValidDateKey(next) && (!isValidDateKey(endDate) || endDate < next)) {
                          setEndDate(next);
                        }
                      }}
                      className={`${INPUT_CLASS} sm:max-w-xs`}
                    />
                    {isValidDateKey(startDate) && (
                      <span className="mt-1 block text-lg text-slate-700">{formatFullDate(startDate)}</span>
                    )}
                  </label>
                  <span className="pb-10 text-2xl text-slate-500">〜</span>
                  <label htmlFor="schedule-end-date" className="block">
                    <span className="mb-2 block text-xl font-bold text-slate-800">終了日</span>
                    <input
                      id="schedule-end-date"
                      type="date"
                      value={endDate}
                      disabled={Boolean(editing && isPastScheduleDate(editing.schedule_date))}
                      onChange={(event) => setEndDate(event.target.value)}
                      className={`${INPUT_CLASS} sm:max-w-xs`}
                    />
                    {isValidDateKey(endDate) && (
                      <span className="mt-1 block text-lg text-slate-700">{formatFullDate(endDate)}</span>
                    )}
                  </label>
                </div>
              ) : (
                <>
                  <label htmlFor="schedule-date" className={LABEL_CLASS}>
                    日付
                    {isValidDateKey(date) && (
                      <span className="ml-3 font-normal text-slate-600">{formatFullDate(date)}</span>
                    )}
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="schedule-date"
                      type="date"
                      value={date}
                      disabled={Boolean(editing && isPastScheduleDate(editing.schedule_date))}
                      onChange={(event) => setDate(event.target.value)}
                      className={`${INPUT_CLASS} sm:max-w-xs`}
                    />
                  </div>
                </>
              )}
              {editing && scheduleChanged && scheduleChangedReason.trim() && !equipmentUnits.some((unit) => unit.schedule_changed) ? (
                <p className="mt-2 text-base font-bold text-green-800">
                  予定変更：{scheduleChangedReason.trim()}
                </p>
              ) : null}
              {editingMulti && (
                <p className="mt-2 text-base text-slate-600">
                  会社名・現場・期間・ハンコは工事全体に反映します。作業内容と担当者は、開いている日だけ保存します。
                </p>
              )}
              {multiDay && isValidDateKey(startDate) && isValidDateKey(endDate) && endDate >= startDate && (
                <div className="mt-4 rounded-xl border-2 border-sky-200 bg-white px-4 py-3">
                  <p className="text-lg font-bold text-slate-900">
                    作業日：{workPreview.workDates.length}日
                    <span className="ml-2 text-base font-normal text-slate-600">
                      （休日は作業日数に含みません）
                    </span>
                  </p>
                  {workPreview.workDates.length > 0 ? (
                    <p className="mt-2 text-base leading-relaxed text-slate-800">
                      {workPreview.workDates
                        .map((day) => `${day.slice(5).replace("-", "/")}（${weekdayLabelJa(day)}）`)
                        .join("、")}
                    </p>
                  ) : (
                    <p className="mt-2 text-base font-bold text-red-700">
                      期間内に営業日がありません。下の休日を作業日に含めるか、期間を変えてください。
                    </p>
                  )}
                  {workPreview.holidays.length > 0 && (
                    <div className="mt-3 border-t border-slate-200 pt-3">
                      <p className="mb-2 text-base font-bold text-slate-800">
                        休日を作業日に含める（必要なときだけ）
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {workPreview.holidays.map((day) => {
                          const selected = includeHolidayDates.includes(day);
                          return (
                            <button
                              key={day}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => toggleIncludeHoliday(day)}
                              className={`min-h-12 rounded-xl border-2 px-3 text-base font-bold ${
                                selected
                                  ? "border-amber-700 bg-amber-600 text-white"
                                  : "border-slate-300 bg-slate-50 text-slate-800"
                              }`}
                            >
                              {day.slice(5).replace("-", "/")}（{weekdayLabelJa(day)}）
                              {selected ? " 含める" : ""}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {entryType === "other" && (
            <div className={SECTION_CLASS}>
              <section>
                <label htmlFor="schedule-other-title" className={LABEL_CLASS}>
                  項目名
                  <span className="ml-2 text-lg font-normal text-red-600">（必須・自由入力）</span>
                </label>
                <input
                  id="schedule-other-title"
                  type="text"
                  value={customerName}
                  onChange={(event) => setCustomerName(event.target.value)}
                  placeholder="例：検定、研修、会議、健康診断、車検、社内作業"
                  className={INPUT_CLASS}
                  autoComplete="off"
                />
                <p className="mt-2 text-base text-slate-600">
                  同じ日に、異なる項目を複数登録できます。
                </p>
              </section>
            </div>
          )}

          {entryType === "visit" && (
            <div className={SECTION_CLASS}>
              <p className="text-lg text-slate-600">
                出頭先と依頼者は、<span className="font-bold text-red-600">どちらか一方は必ず</span>
                入力してください。
              </p>
              <section>
                <label htmlFor="schedule-site" className={LABEL_CLASS}>
                  出頭先
                  <span className="ml-2 text-lg font-normal text-slate-600">（実際に行く工場・現場）</span>
                </label>
                <input
                  id="schedule-site"
                  type="text"
                  value={siteName}
                  onChange={(event) => setSiteName(event.target.value)}
                  placeholder="例：△△製薬 ○○工場"
                  className={INPUT_CLASS}
                />
              </section>

              <section>
                <label htmlFor="schedule-customer" className={LABEL_CLASS}>
                  依頼者
                </label>
                <input
                  id="schedule-customer"
                  type="text"
                  value={customerName}
                  onChange={(event) => setCustomerName(event.target.value)}
                  placeholder="例：○○産業株式会社"
                  className={INPUT_CLASS}
                />
              </section>
            </div>
          )}

          {!readOnly && !heldMode && editing?.entry_type === "visit" && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void toggleFactoryWork()}
                disabled={factoryBusy}
                aria-pressed={factoryWork}
                className={`min-h-12 rounded-xl border-2 px-4 text-lg font-bold disabled:opacity-60 ${
                  factoryWork
                    ? "border-blue-800 bg-blue-600 text-white"
                    : "border-blue-600 bg-white text-blue-700"
                }`}
              >
                {factoryBusy ? "…" : "工場作業"}
              </button>
              <span className="text-base font-bold text-slate-600">この日だけ切り替わります。</span>
            </div>
          )}

          {entryType === "visit" && (
            <div className={SECTION_CLASS}>
              {editingMulti && editing && (
                <p className="text-lg font-bold text-slate-800">
                  {formatFullDate(editing.schedule_date)}の作業内容
                </p>
              )}
              {equipmentUnits.map((unit, index) => {
                const multi = equipmentUnits.length > 1;
                const unitMembers = getSelectableFieldMembers(members, unit.member_ids);
                return (
                  <div
                    key={`equipment-unit-${index}`}
                    className={
                      index === 0
                        ? "space-y-4"
                        : "space-y-4 rounded-2xl border-2 border-sky-300 bg-sky-50/70 p-4"
                    }
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-lg font-bold text-slate-900">
                        {multi ? `${index + 1}台目の機器` : "作業・機器"}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {editing && !heldMode && entryType === "visit" ? (
                          <button
                            type="button"
                            disabled={readOnly || changedBusy}
                            aria-pressed={unit.schedule_changed}
                            onClick={() => openChangedDialog(index)}
                            className={`min-h-12 rounded-xl border-2 px-4 text-lg font-bold disabled:opacity-60 ${
                              unit.schedule_changed
                                ? "border-green-800 bg-green-600 text-white"
                                : "border-green-600 bg-white text-green-700"
                            }`}
                          >
                            {changedBusy ? "…" : "予定変更"}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => removeEquipmentUnit(index)}
                          className="min-h-12 rounded-xl border-2 border-red-300 bg-white px-4 text-lg font-bold text-red-700"
                        >
                          この機器を削除
                        </button>
                      </div>
                    </div>
                    {unit.schedule_changed ? (
                      <p className="text-base font-bold text-green-800">
                        予定変更{unit.schedule_changed_reason.trim() ? `：${unit.schedule_changed_reason.trim()}` : ""}
                      </p>
                    ) : null}
                    <section>
                      <label htmlFor={`schedule-equipment-${index}`} className={LABEL_CLASS}>
                        機械型式
                      </label>
                      <input
                        id={`schedule-equipment-${index}`}
                        type="text"
                        value={unit.equipment_name}
                        onChange={(event) =>
                          updateUnit(index, { equipment_name: event.target.value })
                        }
                        placeholder={index === 0 ? "例：VS1060ADIII-55" : `${index + 1}台目の型式`}
                        className={INPUT_CLASS}
                      />
                    </section>
                    <section>
                      <label htmlFor={`schedule-machine-number-${index}`} className={LABEL_CLASS}>
                        機械番号
                        <span className="ml-2 text-lg font-normal text-slate-600">（任意）</span>
                      </label>
                      <input
                        id={`schedule-machine-number-${index}`}
                        type="text"
                        value={unit.machine_number}
                        onChange={(event) =>
                          updateUnit(index, { machine_number: event.target.value })
                        }
                        placeholder={index === 0 ? "例：12345" : `${index + 1}台目の機械番号`}
                        className={INPUT_CLASS}
                      />
                    </section>
                    <section>
                      <label htmlFor={`schedule-facility-name-${index}`} className={LABEL_CLASS}>
                        設備名
                        <span className="ml-2 text-lg font-normal text-slate-600">（任意）</span>
                      </label>
                      <input
                        id={`schedule-facility-name-${index}`}
                        type="text"
                        value={unit.facility_name}
                        onChange={(event) =>
                          updateUnit(index, { facility_name: event.target.value })
                        }
                        placeholder="第1工場 コンプレッサー1号機"
                        className={INPUT_CLASS}
                      />
                    </section>
                    <section>
                      <label htmlFor={`schedule-inspection-${index}`} className={LABEL_CLASS}>
                        {editingMulti ? "この日の作業内容" : "作業内容"}
                      </label>
                      <div className="mb-2 flex flex-wrap gap-2">
                        {INSPECTION_TYPE_PRESETS.map((preset) => {
                          const selected = unit.inspection_type === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() =>
                                updateUnit(index, {
                                  inspection_type: selected ? "" : preset,
                                })
                              }
                              aria-pressed={selected}
                              className={`min-h-14 rounded-xl border-2 px-5 text-xl font-bold ${
                                selected
                                  ? "border-orange-700 bg-orange-600 text-white"
                                  : "border-orange-300 bg-white text-orange-800"
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        id={`schedule-inspection-${index}`}
                        type="text"
                        value={unit.inspection_type}
                        onChange={(event) =>
                          updateUnit(index, { inspection_type: event.target.value })
                        }
                        placeholder={
                          index === 0
                            ? "その他はここに入力（例：5年点検）"
                            : `${index + 1}台目の作業内容`
                        }
                        className={INPUT_CLASS}
                      />
                    </section>
                    {index > 0 && !(entryType === "visit" && multiDay && !editing) && (
                      <>
                        <label className="flex items-center gap-3 text-lg font-bold text-slate-800">
                          <input
                            type="checkbox"
                            checked={unit.separateMembers}
                            onChange={(event) =>
                              updateUnit(index, {
                                separateMembers: event.target.checked,
                                member_ids: event.target.checked ? unit.member_ids : [],
                              })
                            }
                            className="h-5 w-5"
                          />
                          {index + 1}台目の担当者を別に指定する
                        </label>
                        {unit.separateMembers && (
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                            {unitMembers.map((member) => {
                              const selected = unit.member_ids.includes(member.id);
                              const facts = assigneeFacts.get(member.id);
                              const elsewhere = facts?.elsewhere ?? [];
                              return (
                                <AssigneePickButton
                                  key={member.id}
                                  name={member.name}
                                  selected={selected}
                                  offNotes={facts?.offNotes ?? []}
                                  placement={
                                    elsewhere.length > 0 ? `配置済：${elsewhere.join("・")}` : null
                                  }
                                  disabled={readOnly}
                                  onClick={() => toggleUnitMember(index, member.id)}
                                  selectedClassName="border-sky-800 bg-sky-700 text-white"
                                  idleClassName="border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                                  placementSelectedClassName="text-sky-100"
                                  placementIdleClassName="text-orange-700"
                                />
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
              {equipmentUnits.length < MAX_EQUIPMENT_UNITS && (
                <button
                  type="button"
                  onClick={addEquipmentUnit}
                  className="min-h-14 w-full rounded-xl border-2 border-dashed border-sky-500 bg-sky-50 px-4 text-xl font-bold text-sky-900 hover:bg-sky-100"
                >
                  ＋ 機器追加
                </button>
              )}
            </div>
          )}

          <div className={SECTION_CLASS}>
            <section>
              <span className={LABEL_CLASS}>案件担当者</span>
              <p className="mb-2 text-base text-slate-600">
                現場の作業担当者とは別です。ハンコを選んでも、下の現場作業担当者には自動では入りません。
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6">
                {CASE_OWNERS.map((name) => {
                  const selected = caseOwner === name;
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setCaseOwner(selected ? "" : name)}
                      className={`min-h-14 rounded-xl border-2 px-2 text-xl font-bold ${
                        selected
                          ? "border-red-800 bg-red-700 text-white"
                          : "border-red-200 bg-white text-red-800 hover:bg-red-50"
                      }`}
                    >
                      {selected ? "✓ " : ""}
                      {name}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-pressed={!caseOwner}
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
            </section>
          </div>

          <div className={SECTION_CLASS}>
            <section>
              {entryType === "visit" && multiDay && !editing ? (
                <p className="rounded-xl bg-white px-4 py-3 text-lg text-slate-700">
                  連続日程の登録では、現場担当者は入れません。今日の配置で、その日ごとに決めてください。案件担当者のハンコはこれまでどおり選べます。
                </p>
              ) : null}
              {entryType === "visit" && multiDay && editing ? (
                <p className="mb-3 rounded-xl bg-white px-4 py-3 text-lg text-slate-700">
                  担当者の追加・変更・解除は、いま開いている日だけに反映されます。他の日の担当者はそのままです。
                </p>
              ) : null}
              {!(entryType === "visit" && multiDay && !editing) && (
              <>
              <span className={LABEL_CLASS}>
                {entryType === "visit"
                  ? equipmentUnits.length > 1
                    ? "作業担当者（共通）"
                    : "担当者"
                  : entryType === "other"
                    ? "担当者・参加者"
                    : `${SCHEDULE_ENTRY_TYPE_LABELS[entryType]}の人`}
                <span className="ml-2 text-lg font-normal text-slate-600">（何人でも選べます）</span>
              </span>
              {selectableMembers.length === 0 ? (
                <p className="rounded-xl bg-white px-4 py-3 text-lg text-slate-700">
                  社員が登録されていません。「社員マスタ」から追加してください。
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                  {selectableMembers.map((member) => {
                    const selected = memberIds.includes(member.id);
                    const facts = assigneeFacts.get(member.id);
                    const elsewhere = facts?.elsewhere ?? [];
                    return (
                      <AssigneePickButton
                        key={member.id}
                        name={member.name}
                        selected={selected}
                        offNotes={facts?.offNotes ?? []}
                        placement={
                          elsewhere.length > 0 ? `配置済：${elsewhere.join("・")}` : null
                        }
                        disabled={readOnly}
                        onClick={() => toggleMember(member.id)}
                        nameClassName="text-2xl"
                        selectedClassName="border-emerald-800 bg-emerald-700 text-white"
                        idleClassName="border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                        placementSelectedClassName="text-emerald-100"
                        placementIdleClassName="text-orange-700"
                      />
                    );
                  })}
                </div>
              )}
              </>
              )}
            </section>
          </div>

          <div className={SECTION_CLASS}>
            <section>
              <span className={LABEL_CLASS}>
                開始・終了時刻
                <span className="ml-2 text-lg font-normal text-slate-600">（なくてもOK）</span>
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="time"
                  aria-label="開始時刻"
                  value={startTime}
                  onChange={(event) => setStartTime(event.target.value)}
                  className={`${INPUT_CLASS} w-auto min-w-[9rem]`}
                />
                <span className="text-2xl text-slate-500">〜</span>
                <input
                  type="time"
                  aria-label="終了時刻"
                  value={endTime}
                  onChange={(event) => setEndTime(event.target.value)}
                  className={`${INPUT_CLASS} w-auto min-w-[9rem]`}
                />
                {(startTime || endTime) && (
                  <button
                    type="button"
                    onClick={() => {
                      setStartTime("");
                      setEndTime("");
                    }}
                    className="min-h-14 rounded-xl border-2 border-slate-300 bg-white px-4 text-lg text-slate-700"
                  >
                    時間を消す
                  </button>
                )}
              </div>
            </section>

            {entryType === "visit" && redSupported && (
              <section>
                <label htmlFor="schedule-red-note" className={LABEL_CLASS}>
                  <span className="text-red-600">赤文字メモ</span>
                  <span className="ml-2 text-lg font-normal text-slate-600">（例：3日目/3日。月間予定に赤で表示）</span>
                </label>
                <input
                  id="schedule-red-note"
                  type="text"
                  value={redNote}
                  onChange={(event) => setRedNote(event.target.value)}
                  placeholder="例：1日目 / 3日目/3日"
                  className={`${INPUT_CLASS} font-bold text-red-600`}
                />
              </section>
            )}
            {entryType === "visit" && redSupported === false && !editing && redNote.trim() && (
              <p className="rounded-xl bg-white px-4 py-3 text-base text-slate-700">
                赤文字メモ「<span className="font-bold text-red-600">{redNote.trim()}</span>
                」は、備考の先頭に入れて保存します（赤文字メモ用のDB更新が未適用のため）。
              </p>
            )}

            <section>
              <label htmlFor="schedule-notes" className={LABEL_CLASS}>
                備考
              </label>
              <textarea
                id="schedule-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                rows={3}
                className={INPUT_CLASS}
              />
            </section>
          </div>
        </fieldset>
        </div>

        <div className="app-modal-footer border-t-2 border-slate-200 px-4 py-4 sm:px-5">
          {error && (
            <p className="mb-3 rounded-xl border-2 border-red-200 bg-red-50 px-4 py-3 text-lg font-bold text-red-800" role="alert">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {readOnly ? (
              <button
                type="button"
                onClick={onClose}
                className="min-h-16 flex-1 rounded-xl border-2 border-slate-400 bg-white px-6 text-xl font-bold text-slate-700 hover:bg-slate-50 sm:flex-none"
              >
                閉じる
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={busy}
                  className="min-h-16 flex-1 rounded-xl bg-emerald-700 px-8 text-2xl font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-60 sm:flex-none"
                >
                  {busy ? "保存中…" : "保存する"}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  className="min-h-16 rounded-xl border-2 border-slate-400 bg-white px-6 text-xl font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  キャンセル
                </button>
                {editing && (heldMode || !isPastScheduleDate(editing.schedule_date)) && (
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={busy}
                    className="ml-auto min-h-16 rounded-xl border-2 border-red-500 bg-red-50 px-5 text-xl font-bold text-red-700 hover:bg-red-100 disabled:opacity-60"
                  >
                    削除
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {changedDialogOpen && editing && changedUnitIndex != null && (
        <div
          className="fixed left-0 top-0 z-[60] flex h-full w-full items-center justify-center bg-slate-900/40 px-3"
          role="presentation"
          onClick={() => !changedBusy && !holdBusy && setChangedDialogOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="予定変更の理由"
            className="w-full max-w-md rounded-2xl border-2 border-green-700 bg-white p-4 shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-2 flex items-start justify-between gap-2">
              <p className="text-xl font-bold text-green-800">
                予定変更
                {equipmentUnits.length > 1 ? `（${changedUnitIndex + 1}台目）` : ""}
              </p>
              <button
                type="button"
                disabled={changedBusy || holdBusy || readOnly}
                onClick={() => setHoldConfirmOpen(true)}
                className="min-h-10 rounded-xl border-2 border-orange-500 bg-orange-50 px-3 text-sm font-bold text-orange-900 disabled:opacity-60"
              >
                保留工事に追加
              </button>
            </div>
            {holdConfirmOpen ? (
              <div className="mb-3 rounded-xl border-2 border-orange-300 bg-orange-50 p-3">
                <p className="text-base font-bold text-slate-900">この機器を保留工事へ移しますか？</p>
                <p className="mt-2 text-sm text-slate-800">
                  対象機器：
                  {[
                    equipmentUnits[changedUnitIndex]?.equipment_name,
                    equipmentUnits[changedUnitIndex]?.machine_number,
                    equipmentUnits[changedUnitIndex]?.facility_name,
                    equipmentUnits[changedUnitIndex]?.inspection_type,
                  ]
                    .map((part) => String(part ?? "").trim())
                    .filter(Boolean)
                    .join(" / ") || `${changedUnitIndex + 1}台目`}
                </p>
                <p className="mt-1 text-sm text-slate-700">
                  お客様名・出頭先・依頼者は元の予定から引き継ぎます。成功後、この機器だけカレンダーから外します。
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={holdBusy}
                    onClick={() => void moveChangedUnitToHeld()}
                    className="min-h-12 rounded-xl border-2 border-orange-700 bg-orange-600 px-4 text-lg font-bold text-white disabled:opacity-60"
                  >
                    {holdBusy ? "…" : "移動する"}
                  </button>
                  <button
                    type="button"
                    disabled={holdBusy}
                    onClick={() => setHoldConfirmOpen(false)}
                    className="min-h-12 rounded-xl border-2 border-slate-400 bg-white px-4 text-lg font-bold text-slate-700 disabled:opacity-60"
                  >
                    キャンセル
                  </button>
                </div>
              </div>
            ) : (
              <>
                <label htmlFor="schedule-changed-reason" className="mb-2 block text-base font-bold text-slate-800">
                  理由（任意）
                </label>
                <textarea
                  id="schedule-changed-reason"
                  value={changedReasonDraft}
                  onChange={(event) => setChangedReasonDraft(event.target.value)}
                  rows={3}
                  className="mb-3 w-full rounded-xl border-2 border-slate-300 px-3 py-2 text-lg"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={changedBusy}
                    onClick={() => void saveScheduleChanged(true, changedReasonDraft)}
                    className="min-h-12 rounded-xl border-2 border-green-800 bg-green-600 px-4 text-lg font-bold text-white disabled:opacity-60"
                  >
                    確定
                  </button>
                  <button
                    type="button"
                    disabled={changedBusy}
                    onClick={() => setChangedDialogOpen(false)}
                    className="min-h-12 rounded-xl border-2 border-slate-400 bg-white px-4 text-lg font-bold text-slate-700 disabled:opacity-60"
                  >
                    キャンセル
                  </button>
                  {equipmentUnits[changedUnitIndex]?.schedule_changed && (
                    <button
                      type="button"
                      disabled={changedBusy}
                      onClick={() => void saveScheduleChanged(false, "")}
                      className="min-h-12 rounded-xl border-2 border-slate-500 bg-slate-50 px-4 text-lg font-bold text-slate-800 disabled:opacity-60"
                    >
                      予定変更を解除
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
