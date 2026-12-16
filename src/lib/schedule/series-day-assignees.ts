/**
 * 連続日程の担当者は日ごと。
 * 新規の訪問連続日程は現場担当を空のまま登録し、別の日へは引き継がない。
 * 既存の日別担当は、いま開いている日以外を上書きしない。
 */

export type SeriesDayUnit = {
  unit_index: number;
  equipment_name: string;
  inspection_type: string;
  member_ids: string[];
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

export function equipmentUnitsForSeriesDay(input: {
  visit: boolean;
  sameDate: boolean;
  anchor: boolean;
  submitted: SeriesDayUnit[];
  existingUnits: SeriesDayUnit[];
}): SeriesDayUnit[] {
  const existingByIndex = new Map(
    input.existingUnits.map((unit) => [unit.unit_index, unit.member_ids])
  );
  return input.submitted.map((unit) => {
    let memberIds: string[];
    if (!input.sameDate) {
      memberIds = input.visit ? [] : [...unit.member_ids];
    } else if (input.anchor) {
      memberIds = [...unit.member_ids];
    } else {
      memberIds = [...(existingByIndex.get(unit.unit_index) ?? [])];
    }
    return {
      unit_index: unit.unit_index,
      equipment_name: unit.equipment_name,
      inspection_type: unit.inspection_type,
      member_ids: memberIds,
    };
  });
}
