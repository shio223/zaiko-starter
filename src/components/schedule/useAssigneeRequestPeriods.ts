"use client";

import { useMemo } from "react";
import { useScheduleDayInfo } from "@/components/schedule/useScheduleDayInfo";
import { fixedOffMemberIdsOnDate } from "@/lib/schedule/fixed-off";

const EMPTY_PERIODS: Record<string, string> = {};
const EMPTY_IDS: ReadonlySet<string> = new Set();

/** 指定日の休み希望（終日 / 午前 / 午後）。予定日が空のときは読まない */
export function useAssigneeRequestPeriods(date: string): Record<string, string> {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const key = valid ? date : "1970-01-01";
  const { dayOffPeriodByDate } = useScheduleDayInfo(key, key);
  if (!valid) return EMPTY_PERIODS;
  return dayOffPeriodByDate.get(date) ?? EMPTY_PERIODS;
}

/** 指定日に固定休みが効いている社員ID。臨時出勤の日は含まない */
export function useFixedOffMemberIds(date: string): ReadonlySet<string> {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const key = valid ? date : "1970-01-01";
  const { fixedOffs, fixedOffExceptions } = useScheduleDayInfo(key, key);
  return useMemo(() => {
    if (!valid) return EMPTY_IDS;
    return new Set(fixedOffMemberIdsOnDate(key, fixedOffs, fixedOffExceptions));
  }, [valid, key, fixedOffs, fixedOffExceptions]);
}
