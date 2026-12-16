"use client";

import { useScheduleDayInfo } from "@/components/schedule/useScheduleDayInfo";

const EMPTY_PERIODS: Record<string, string> = {};

/** 指定日の休み希望（終日 / 午前 / 午後）。予定日が空のときは読まない */
export function useAssigneeRequestPeriods(date: string): Record<string, string> {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const key = valid ? date : "1970-01-01";
  const { dayOffPeriodByDate } = useScheduleDayInfo(key, key);
  if (!valid) return EMPTY_PERIODS;
  return dayOffPeriodByDate.get(date) ?? EMPTY_PERIODS;
}
