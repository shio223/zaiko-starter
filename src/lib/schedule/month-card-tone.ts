/** 月間予定の訪問カード色。今日の配置では使わない。 */

export type MonthCardPaint = {
  background: string;
  border: string;
};

const GREEN: MonthCardPaint = { background: "#91C5A0", border: "#24663B" };
const PURPLE: MonthCardPaint = { background: "#B49AD6", border: "#69409A" };
const BROWN: MonthCardPaint = { background: "#C6A17D", border: "#80512C" };
/** 今日の配置の突発行と同じオレンジ（orange-50 / orange-400） */
const EMERGENCY: MonthCardPaint = { background: "#fff7ed", border: "#fb923c" };

/** シリーズ全体の登録日数。休日を挟んでも日数は変えない */
export function monthSeriesPaint(seriesLength: number | null | undefined): MonthCardPaint | null {
  const length = seriesLength ?? 0;
  if (length >= 4) return BROWN;
  if (length === 3) return PURPLE;
  if (length === 2) return GREEN;
  return null;
}

/** 突発、なければ連続日数。帰社では色を変えない。 */
export function monthVisitPaint(input: {
  seriesLength: number | null | undefined;
  emergency: boolean;
}): MonthCardPaint | null {
  if (input.emergency) return EMERGENCY;
  return monthSeriesPaint(input.seriesLength);
}

/**
 * 工場作業の日だけ、連続日数と同じ色相の薄い背景にする。
 * 枠線は monthSeriesPaint の色を維持する。
 */
export function monthFactoryWorkBackground(seriesLength: number | null | undefined): string {
  const length = seriesLength ?? 0;
  if (length >= 4) return "#EDE2D6";
  if (length === 3) return "#EAE3F3";
  if (length === 2) return "#E1EFE3";
  return "#EDF5FA";
}
