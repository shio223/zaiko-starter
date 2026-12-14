/**
 * 帰社時刻（returned_at）の時・分編集用ヘルパー。
 * DB は timestamptz。画面の時分は Asia/Tokyo で扱う。
 */

const JAPAN_HM = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** ISO 日時から日本時間の時・分を取り出す */
export function parseJapanHourMinute(
  iso: string | null | undefined
): { hour: number; minute: number } | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = JAPAN_HM.formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return { hour, minute };
}

/** 予定日（YYYY-MM-DD）＋日本時間の時分 → timestamptz 用 ISO（+09:00） */
export function japanLocalToIso(dateKey: string, hour: number, minute: number): string {
  const h = Math.max(0, Math.min(23, Math.floor(hour)));
  const m = Math.max(0, Math.min(59, Math.floor(minute)));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dateKey}T${pad(h)}:${pad(m)}:00+09:00`;
}

/** 帰社時刻として妥当な ISO か（パース可能） */
export function isValidReturnedAtIso(value: string): boolean {
  const t = Date.parse(value);
  return Number.isFinite(t);
}
