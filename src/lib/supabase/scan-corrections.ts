/**
 * 紙スキャンの候補表示に使う「過去の手動修正」の取得元。
 *
 * 紙スキャンの履歴（paper_scans・021）には、読み取った直後の結果（recognized）と、
 * 社員が確認・修正して登録した内容（confirmed）が残っている。
 * 「読み取り結果 → 直した後の値」の組を集め、同じ読み間違いが出たときの候補にする。
 * 読み取り結果が（比較用キーで）完全に同じときだけ使い、似ているだけの値は同一視しない。
 * 021 が未適用・取得に失敗したときは、何も追加せずに従来どおり動く。
 */
import type { DictionarySource } from "@/lib/ocr/candidates";
import { buildCorrections, type HistoryJson } from "@/lib/ocr/correction-history";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";

/** 直近いくつ分の履歴まで見るか */
const MAX_HISTORY_ROWS = 600;

export const scanCorrectionSource: DictionarySource = {
  id: "paper-scan-corrections",
  load: async () => {
    const { data, error } = await createBrowserSupabaseClient()
      .from("paper_scans")
      .select("recognized,confirmed")
      .order("created_at", { ascending: false })
      .limit(MAX_HISTORY_ROWS);
    if (error) {
      // 021 未適用などは、修正の記録なしで続ける
      return {};
    }
    return { corrections: buildCorrections((data ?? []) as { recognized: HistoryJson; confirmed: HistoryJson }[]) };
  },
};
