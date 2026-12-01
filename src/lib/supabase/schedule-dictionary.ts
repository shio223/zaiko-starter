/**
 * 紙スキャンの候補表示に使う辞書の取得元。
 *
 * 現在は「既存のスケジュールデータ」から、依頼者・出頭先・機器型番・点検区分・赤文字メモを集める。
 * 社員が確認・修正して登録した内容がそのまま次回以降の候補になる。
 * 将来、会社名一覧や型番一覧を追加するときは、同じ DictionarySource を作って
 * PaperScanDialog の取得元リストに足す（このファイルは変更しない）。
 */
import type { DictionarySource } from "@/lib/ocr/candidates";
import { extractRedNotes, normalizeRedText } from "@/lib/ocr/red-note";
import { addDays, todayDateKey } from "@/lib/utils/schedule-date";
import { fetchSchedulesInRange } from "@/lib/supabase/schedules";

/** 過去・未来どこまでの予定を辞書の元にするか（日数） */
const LOOKBACK_DAYS = 730;
const LOOKAHEAD_DAYS = 400;

/** 値ごとの登録回数 */
function countValues(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const raw of values) {
    const v = raw.trim();
    if (v) {
      counts[v] = (counts[v] ?? 0) + 1;
    }
  }
  return counts;
}

/** 登録回数の多い順の値の一覧 */
function byFrequency(counts: Record<string, number>): string[] {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([value]) => value);
}

export const scheduleDictionarySource: DictionarySource = {
  id: "schedules",
  load: async () => {
    const today = todayDateKey();
    const schedules = await fetchSchedulesInRange(
      addDays(today, -LOOKBACK_DAYS),
      addDays(today, LOOKAHEAD_DAYS)
    );
    const visits = schedules.filter((s) => s.entry_type === "visit");
    const customers = countValues(visits.map((s) => s.customer_name));
    const sites = countValues(visits.map((s) => s.site_name));
    const models = countValues(visits.map((s) => s.equipment_name));
    const inspections = countValues(visits.map((s) => s.inspection_type));
    // 赤文字メモの列（022 適用後）と、022 適用前に備考の先頭へ入れていたもの
    const redNotes = countValues(
      visits.flatMap((s) => [
        ...(s.red_note ? [normalizeRedText(s.red_note)] : []),
        ...extractRedNotes(s.notes),
      ])
    );
    // 社員が確認・修正して登録した内容がそのまま次回以降の候補になる。登録回数の多い値ほど上に出す
    return {
      customers: byFrequency(customers),
      sites: byFrequency(sites),
      models: byFrequency(models),
      inspections: byFrequency(inspections),
      redNotes: byFrequency(redNotes),
      usage: { customers, sites, models, inspections, redNotes },
    };
  },
};
