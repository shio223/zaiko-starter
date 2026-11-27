/**
 * スケジュール画面共通ナビ「紙スキャン」→ 各ボードでダイアログを開くための橋渡し。
 * （ルート遷移せず、今日の配置 / 月間予定のどちらからでも同じ PaperScanDialog を使う）
 */

type PaperScanListener = () => void;

const listeners = new Set<PaperScanListener>();

export function requestPaperScan(): void {
  listeners.forEach((listener) => listener());
}

export function subscribePaperScan(listener: PaperScanListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
