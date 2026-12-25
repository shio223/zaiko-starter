import { readMachineKey } from "@/lib/schedule/machine-key";
import type { Schedule, ScheduleEquipmentUnit } from "@/lib/types/schedule";

export const MAX_EQUIPMENT_UNITS = 20;

/** 空の機器スロット（フォーム初期値） */
export function emptyEquipmentUnit(): ScheduleEquipmentUnit {
  return {
    unit_index: 1,
    equipment_name: "",
    machine_number: "",
    facility_name: "",
    inspection_type: "",
    member_ids: [],
  };
}

/**
 * 予定から機器一覧を得る。
 * equipment_units があればそれを使い、無ければ従来列（1台目 + 任意の2台目）から組み立てる。
 */
export function getEquipmentUnits(
  schedule: Pick<
    Schedule,
    | "entry_type"
    | "equipment_name"
    | "inspection_type"
    | "equipment_name_2"
    | "inspection_type_2"
    | "equipment2_member_ids"
    | "equipment_units"
  >
): ScheduleEquipmentUnit[] {
  if (schedule.entry_type !== "visit") {
    return [];
  }
  const fromChild = schedule.equipment_units;
  if (Array.isArray(fromChild) && fromChild.length > 0) {
    return normalizeEquipmentUnits(fromChild);
  }
  const units: ScheduleEquipmentUnit[] = [
    {
      unit_index: 1,
      equipment_name: schedule.equipment_name ?? "",
      machine_number: "",
      facility_name: "",
      inspection_type: schedule.inspection_type ?? "",
      member_ids: [],
    },
  ];
  const name2 = schedule.equipment_name_2?.trim() ?? "";
  if (name2) {
    units.push({
      unit_index: 2,
      equipment_name: schedule.equipment_name_2 ?? "",
      machine_number: "",
      facility_name: "",
      inspection_type: schedule.inspection_type_2 ?? "",
      member_ids: Array.isArray(schedule.equipment2_member_ids)
        ? schedule.equipment2_member_ids
        : [],
    });
  }
  return units;
}

/** unit_index を 1..N に振り直し、空行を落とさない（保存前の正規化） */
export function normalizeEquipmentUnits(
  units: Array<Partial<ScheduleEquipmentUnit> | null | undefined>
): ScheduleEquipmentUnit[] {
  const cleaned = units
    .filter((unit): unit is Partial<ScheduleEquipmentUnit> => Boolean(unit))
    .slice(0, MAX_EQUIPMENT_UNITS)
    .map((unit, index) => {
      const machineKey = readMachineKey(unit.machine_key);
      return {
        unit_index: index + 1,
        equipment_name: String(unit.equipment_name ?? "").trim(),
        machine_number: String(unit.machine_number ?? "").trim(),
        facility_name: String(unit.facility_name ?? "").trim(),
        inspection_type: String(unit.inspection_type ?? "").trim(),
        member_ids: Array.isArray(unit.member_ids)
          ? [...new Set(unit.member_ids.filter((id): id is string => typeof id === "string" && Boolean(id)))]
          : [],
        ...(machineKey ? { machine_key: machineKey } : {}),
        schedule_changed: Boolean(unit.schedule_changed),
        schedule_changed_reason: unit.schedule_changed
          ? String(unit.schedule_changed_reason ?? "").trim()
          : "",
      };
    });
  return cleaned.length > 0 ? cleaned : [emptyEquipmentUnit()];
}

export function equipmentUnitCount(
  schedule: Parameters<typeof getEquipmentUnits>[0]
): number {
  if (schedule.entry_type !== "visit") return 0;
  return getEquipmentUnits(schedule).length;
}

/** 2台以上なら true（従来 hasDualEquipment と同等） */
export function hasMultiEquipment(
  schedule: Parameters<typeof getEquipmentUnits>[0]
): boolean {
  return equipmentUnitCount(schedule) >= 2;
}

/** 表示ラベル「1日2台」「1日3台」…。1台以下は空文字 */
export function multiEquipmentLabel(
  scheduleOrCount: Parameters<typeof getEquipmentUnits>[0] | number
): string {
  const count =
    typeof scheduleOrCount === "number"
      ? scheduleOrCount
      : equipmentUnitCount(scheduleOrCount);
  if (count < 2) return "";
  return `1日${count}台`;
}

/** 互換: レガシー列へ写す（1台目は save_schedule 本体、2台目は dual 更新） */
export function legacyDualFromUnits(units: ScheduleEquipmentUnit[]): {
  equipment_name: string;
  inspection_type: string;
  equipment_name_2: string;
  inspection_type_2: string;
  equipment2_member_ids: string[];
} {
  const normalized = normalizeEquipmentUnits(units);
  const first = normalized[0] ?? emptyEquipmentUnit();
  const second = normalized[1];
  return {
    equipment_name: first.equipment_name,
    inspection_type: first.inspection_type,
    equipment_name_2: second?.equipment_name ?? "",
    inspection_type_2: second ? second.inspection_type : "",
    equipment2_member_ids: second?.equipment_name
      ? second.member_ids
      : [],
  };
}

export function dualBackToneClass(frontClass: string): string {
  if (frontClass.includes("emerald")) {
    return "border-emerald-400 bg-emerald-200";
  }
  if (frontClass.includes("purple")) {
    return "border-purple-300 bg-purple-100";
  }
  if (frontClass.includes("#e4d7c3") || frontClass.includes("#f7f3ea")) {
    return "border-[#cfc0a8] bg-[#ebe3d4]";
  }
  if (frontClass.includes("#ead9cc") || frontClass.includes("#f8f1ea")) {
    return "border-[#d4c0b0] bg-[#efe4da]";
  }
  return "border-sky-400 bg-sky-200";
}
