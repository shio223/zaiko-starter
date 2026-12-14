/**
 * 端末認証状態の確認。
 * 同時呼び出しは1本にまとめ、直後の重複（ゲート＋ロック画面の両マウント等）も
 * 短い窓で同じ応答を再利用する。認証そのものは省略しない。
 */
let inflight: Promise<Response> | null = null;
let recent: { at: number; response: Response } | null = null;
const RECENT_MS = 800;

export function fetchDeviceStatus(): Promise<Response> {
  const now = Date.now();
  if (recent && now - recent.at < RECENT_MS) {
    return Promise.resolve(recent.response.clone());
  }
  if (!inflight) {
    inflight = fetch("/api/auth/device/status", {
      credentials: "include",
      cache: "no-store",
    })
      .then((response) => {
        recent = { at: Date.now(), response: response.clone() };
        return response;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight.then((response) => response.clone());
}
