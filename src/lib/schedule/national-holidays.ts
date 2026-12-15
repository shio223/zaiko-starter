/**
 * 日本の国民の祝日（振替休日・国民の休日含む）。
 * データは @holiday-jp/holiday_jp（内閣府公表 CSV 由来）をアプリ内に同梱。
 * 画面表示時に外部通信しない。
 */
import holidayJp from "@holiday-jp/holiday_jp";

function dateFromKey(dateKey: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  // 暦日部品で生成（Vercel UTC / 端末ローカルどちらでも同じ年月日）
  return new Date(y, m - 1, d);
}

/** 国民の祝日（振替休日・国民の休日含む）なら祝日名、否则 null */
export function nationalHolidayName(dateKey: string): string | null {
  const date = dateFromKey(dateKey);
  if (!date || !holidayJp.isHoliday(date)) return null;
  const hit = holidayJp.between(date, date)[0];
  return hit?.name ?? null;
}

export function isNationalHoliday(dateKey: string): boolean {
  return nationalHolidayName(dateKey) !== null;
}

/** 期間内の国民の祝日一覧（YYYY-MM-DD → 名称） */
export function nationalHolidaysBetween(
  start: string,
  end: string
): { date: string; name: string }[] {
  if (end < start) return [];
  const from = dateFromKey(start);
  const to = dateFromKey(end);
  if (!from || !to) return [];
  return holidayJp.between(from, to).map((h) => {
    const y = h.date.getFullYear();
    const m = String(h.date.getMonth() + 1).padStart(2, "0");
    const d = String(h.date.getDate()).padStart(2, "0");
    return { date: `${y}-${m}-${d}`, name: h.name };
  });
}
