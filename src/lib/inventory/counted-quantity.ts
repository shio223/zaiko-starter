/** 実棚数。マイナスは拒否する。未入力は null。既存の在庫数はここでは変更しない。 */

export type CountedQuantityCheck =
  | { ok: true; value: number }
  | { ok: false; reason: "empty" | "invalid" };

export function checkCountedQuantity(raw: string): CountedQuantityCheck {
  const text = raw.trim();
  if (!text) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, reason: "invalid" };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return { ok: false, reason: "invalid" };
  return { ok: true, value };
}

export function countedQuantityError(raw: string): string | null {
  const checked = checkCountedQuantity(raw);
  if (checked.ok) return null;
  if (checked.reason === "empty") return "実棚数を入力してください。";
  return "実棚数は0以上で入力してください。";
}
