import type { KeyenceImportRow, KeyenceMovementType } from "@/lib/types/keyence-import";

/**
 * 同一品番のプレビュー行＋編集中の1件を順に適用した「反映後予定在庫」。
 * DBは変更しない。表示用の計算のみ。
 */
export function computeProjectedQuantity(options: {
  partNumber: string;
  currentQuantity: number;
  rows: KeyenceImportRow[];
  /** 一覧未追加の編集中行（任意） */
  draft?: {
    movement_type: KeyenceMovementType | null;
    quantity: number | null;
  };
  /** 編集中に除外する既存行 id（同一行の差し替え計算用） */
  excludeRowId?: string;
}): number {
  const part = options.partNumber;
  let qty = options.currentQuantity;

  for (const row of options.rows) {
    if (options.excludeRowId && row.id === options.excludeRowId) continue;
    if (row.part_number !== part) continue;
    if (row.mode === 3) continue;
    if (row.quantity == null || row.quantity <= 0) continue;
    if (row.movement_type === "in") qty += row.quantity;
    else if (row.movement_type === "out") qty -= row.quantity;
  }

  const draft = options.draft;
  if (
    draft &&
    draft.movement_type &&
    draft.quantity != null &&
    draft.quantity > 0
  ) {
    if (draft.movement_type === "in") qty += draft.quantity;
    else if (draft.movement_type === "out") qty -= draft.quantity;
  }

  return qty;
}
