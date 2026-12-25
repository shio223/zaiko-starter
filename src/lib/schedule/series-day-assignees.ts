/**
 * 連続日程の担当者は日ごと。
 * 新規の訪問連続日程は現場担当を空のまま登録し、別の日へは引き継がない。
 * 既存の日別担当は、いま開いている日以外を上書きしない。
 */

export type SeriesDayUnit = {
  unit_index: number;
  equipment_name: string;
  machine_number?: string;
  facility_name?: string;
  inspection_type: string;
  member_ids: string[];
  machine_key?: string;
  schedule_changed?: boolean;
  schedule_changed_reason?: string;
};

export function assigneesForSeriesDay(input: {
  visit: boolean;
  /** 同じ日付の既存行。別日の行を使い回すときは false */
  sameDate: boolean;
  /** 画面で開いている日 */
  anchor: boolean;
  submittedMemberIds: string[];
  existingMemberIds: string[];
}): string[] {
  if (!input.sameDate) {
    return input.visit ? [] : [...input.submittedMemberIds];
  }
  if (input.anchor) return [...input.submittedMemberIds];
  return [...input.existingMemberIds];
}

function copyUnits(units: SeriesDayUnit[]): SeriesDayUnit[] {
  return units.map((unit) => ({
    unit_index: unit.unit_index,
    equipment_name: unit.equipment_name,
    machine_number: unit.machine_number ?? "",
    facility_name: unit.facility_name ?? "",
    inspection_type: unit.inspection_type,
    member_ids: [...unit.member_ids],
    ...(unit.machine_key ? { machine_key: unit.machine_key } : {}),
    schedule_changed: Boolean(unit.schedule_changed),
    schedule_changed_reason: unit.schedule_changed ? String(unit.schedule_changed_reason ?? "") : "",
  }));
}

/**
 * 新規の日は、開いている日の機器と作業内容を引き継ぐ。
 * すでに登録されている別の日は、機器ごとの作業内容と担当をそのまま残す。
 */
export function equipmentUnitsForSeriesDay(input: {
  visit: boolean;
  sameDate: boolean;
  anchor: boolean;
  submitted: SeriesDayUnit[];
  existingUnits: SeriesDayUnit[];
}): SeriesDayUnit[] {
  if (input.sameDate && !input.anchor && input.existingUnits.length > 0) {
    return copyUnits(input.existingUnits);
  }
  return input.submitted.map((unit) => ({
    unit_index: unit.unit_index,
    equipment_name: unit.equipment_name,
    machine_number: unit.machine_number ?? "",
    facility_name: unit.facility_name ?? "",
    inspection_type: unit.inspection_type,
    member_ids:
      !input.sameDate && input.visit ? [] : [...unit.member_ids],
    // 別の日・新規の日へ、開いている日の機械キーは渡さない
    ...(input.sameDate && input.anchor && unit.machine_key
      ? { machine_key: unit.machine_key }
      : {}),
    // 予定変更は開いている日だけ。別日へは引き継がない
    schedule_changed: Boolean(input.sameDate && input.anchor && unit.schedule_changed),
    schedule_changed_reason:
      input.sameDate && input.anchor && unit.schedule_changed
        ? String(unit.schedule_changed_reason ?? "")
        : "",
  }));
}
