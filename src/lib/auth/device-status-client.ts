/**
 * 端末認証状態の確認。
 * 同じ画面表示で同時に呼ばれた確認だけを1回の通信にまとめる。
 * 結果は保持しないので、次の確認は必ずサーバーへ問い合わせる。
 */
let inflight: Promise<Response> | null = null;

export function fetchDeviceStatus(): Promise<Response> {
  if (!inflight) {
    inflight = fetch("/api/auth/device/status", {
      credentials: "include",
      cache: "no-store",
    }).finally(() => {
      inflight = null;
    });
  }
  return inflight.then((response) => response.clone());
}
