/**
 * 突発の受付日時表示・JST 日付判定（繰り越し用）・入力部品
 */

function jstParts(date: Date): { date: string; time: string } | null {
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const y = get("year");
  const m = get("month");
  const d = get("day");
  let hour = get("hour");
  const minute = get("minute");
  if (!y || !m || !d || !hour || !minute) return null;
  // 一部環境で 24:xx になることがある
  if (hour === "24") hour = "00";
  return { date: `${y}-${m}-${d}`, time: `${hour}:${minute}` };
}

/** 入力画面を開いた時点の現在日時（JST） */
export function jstNowDateTimeParts(): { date: string; time: string } {
  return jstParts(new Date()) ?? { date: "1970-01-01", time: "00:00" };
}

/** ISO → 日付・時刻入力用（JST） */
export function isoToJstDateTimeParts(iso: string | null | undefined): { date: string; time: string } | null {
  if (!iso) return null;
  return jstParts(new Date(iso));
}

/**
 * JST の date(YYYY-MM-DD) + time(HH:MM) を ISO（UTC オフセット付き）へ。
 * 不正なら null。
 */
export function jstDateTimePartsToIso(date: string, time: string): string | null {
  const d = date.trim();
  const t = time.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  if (!/^\d{2}:\d{2}$/.test(t)) return null;
  const parsed = new Date(`${d}T${t}:00+09:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/** 受付日時の表示。例: 12/15 17:23受付 */
export function formatEmergencyReceivedLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const minute = get("minute");
  if (!month || !day) return null;
  return `${month}/${day} ${hour}:${minute}受付`;
}

/** Asia/Tokyo の暦日 YYYY-MM-DD */
export function jstDateKeyFromIso(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const y = get("year");
  const m = get("month");
  const d = get("day");
  if (!y || !m || !d) return null;
  return `${y}-${m}-${d}`;
}

export function emergencyReceivedAt(emergency: {
  received_at?: string | null;
  created_at: string;
}): string {
  return emergency.received_at || emergency.created_at;
}
