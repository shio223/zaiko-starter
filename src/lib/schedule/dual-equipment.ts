import type { Schedule } from "@/lib/types/schedule";

/** 2台目の機器名が入っていれば「2台」扱い（既存の空欄は1台） */
export function hasDualEquipment(
  schedule: Pick<Schedule, "equipment_name_2" | "entry_type">
): boolean {
  return schedule.entry_type === "visit" && Boolean(schedule.equipment_name_2?.trim());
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
