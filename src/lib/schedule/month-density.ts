/** 月間予定の表示サイズ（端末ごとに localStorage へ保存） */

export type MonthDensity = "small" | "standard" | "large";

export const MONTH_DENSITY_LABELS: Record<MonthDensity, string> = {
  small: "小",
  standard: "標準",
  large: "大",
};

const STORAGE_KEY = "zaiko.schedule.monthDensity.v1";

export function isMonthDensity(value: unknown): value is MonthDensity {
  return value === "small" || value === "standard" || value === "large";
}

/** スマホは「小」。iPad 系（粗いポインタ＋中程度の画面）も「小」。PC は標準 */
export function defaultMonthDensity(): MonthDensity {
  if (typeof window === "undefined") return "standard";
  try {
    const shortest = Math.min(window.innerWidth || 0, window.innerHeight || 0);
    const longest = Math.max(window.innerWidth || 0, window.innerHeight || 0);
    if (shortest > 0 && shortest < 768) return "small";
    const coarse =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    if (coarse && shortest >= 600 && longest <= 1400) return "small";
  } catch {
    // ignore
  }
  return "standard";
}

export function readMonthDensity(): MonthDensity {
  if (typeof window === "undefined") return "standard";
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (isMonthDensity(raw)) return raw;
  } catch {
    // ignore
  }
  return defaultMonthDensity();
}

export function writeMonthDensity(density: MonthDensity): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, density);
  } catch {
    // ignore
  }
}

export type MonthDensityLayout = {
  dateColWidth: number;
  cardMaxWidth: number;
  cardMinWidth: number;
  cardDefaultWidth: number;
  compactBelowWidth: number;
  dayOffVisible: number;
  gapCompact: number;
  gapComfort: number;
  padCompact: number;
  padComfort: number;
  /** ScheduleTicket の等倍基準幅（小さいほどカード内文字が小さめ） */
  ticketFullSizeWidth: number;
  rowMinHeightRem: number;
  dateDayText: string;
  dateWeekText: string;
  dayOffNameText: string;
};

export function layoutForMonthDensity(density: MonthDensity): MonthDensityLayout {
  if (density === "small") {
    return {
      dateColWidth: 64,
      cardMaxWidth: 128,
      cardMinWidth: 28,
      cardDefaultWidth: 110,
      compactBelowWidth: 1200,
      dayOffVisible: 2,
      gapCompact: 1,
      gapComfort: 3,
      padCompact: 1,
      padComfort: 3,
      ticketFullSizeWidth: 190,
      rowMinHeightRem: 3.5,
      dateDayText: "text-2xl",
      dateWeekText: "text-sm",
      dayOffNameText: "text-[11px]",
    };
  }
  if (density === "large") {
    return {
      dateColWidth: 92,
      cardMaxWidth: 240,
      cardMinWidth: 36,
      cardDefaultWidth: 200,
      compactBelowWidth: 900,
      dayOffVisible: 4,
      gapCompact: 3,
      gapComfort: 8,
      padCompact: 3,
      padComfort: 8,
      ticketFullSizeWidth: 140,
      rowMinHeightRem: 5.5,
      dateDayText: "text-4xl",
      dateWeekText: "text-lg",
      dayOffNameText: "text-sm",
    };
  }
  return {
    dateColWidth: 80,
    cardMaxWidth: 176,
    cardMinWidth: 30,
    cardDefaultWidth: 150,
    compactBelowWidth: 900,
    dayOffVisible: 3,
    gapCompact: 2,
    gapComfort: 5,
    padCompact: 2,
    padComfort: 5,
    ticketFullSizeWidth: 160,
    rowMinHeightRem: 4.25,
    dateDayText: "text-3xl",
    dateWeekText: "text-base",
    dayOffNameText: "text-[13px]",
  };
}
