/**
 * 端末ごとのフォークリフトロック有効判定。
 * 未設定・取得失敗時は true（ロックあり）へ倒す。
 */
export function isForkliftLockEnabled(device: {
  forklift_lock_enabled?: boolean | null;
} | null): boolean {
  if (!device) return true;
  return device.forklift_lock_enabled !== false;
}
