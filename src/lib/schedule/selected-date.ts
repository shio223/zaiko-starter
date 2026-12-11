import { isValidDateKey, todayDateKey } from "@/lib/utils/schedule-date";

const STORAGE_KEY = "zaiko-schedule-selected-date";

type StoredDate = {
  date: string;
  savedOn: string;
};

/** 今日の配置で選んでいる日付を、同じタブの再読み込みと画面移動のあいだ保持する */
export function rememberScheduleDate(date: string): void {
  if (typeof window === "undefined" || !isValidDateKey(date)) return;
  const payload: StoredDate = { date, savedOn: todayDateKey() };
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 保存できない環境では、表示中の日付だけを使う
  }
}

/** 日本時間の日付が変わっていたら、保持していた日付は使わない */
export function readRememberedScheduleDate(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDate;
    if (!parsed || parsed.savedOn !== todayDateKey() || !isValidDateKey(parsed.date)) {
      return null;
    }
    return parsed.date;
  } catch {
    return null;
  }
}
