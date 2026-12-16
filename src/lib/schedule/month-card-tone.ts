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

/** 突発、なければ連続日数。帰社や工場作業では色を変えない。 */
export function monthVisitPaint(input: {
  seriesLength: number | null | undefined;
  emergency: boolean;
}): MonthCardPaint | null {
  if (input.emergency) return EMERGENCY;
  return monthSeriesPaint(input.seriesLength);
}
