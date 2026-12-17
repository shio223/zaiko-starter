/**
 * 端末認証状態の確認。
 * 同時呼び出しは1本にまとめ、直後の重複（ゲート＋ロック画面の両マウント等）も
 * 短い窓で同じ応答を再利用する。認証そのものは省略しない。
 */
let inflight: Promise<Response> | null = null;
let recent: { at: number; response: Response } | null = null;
const RECENT_MS = 800;
const DIAG_KEY = "zaiko_diag_pending";

function displayMode(): "browser" | "standalone" {
  if (typeof window === "undefined") return "browser";
  try {
    const nav = window.navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true) return "standalone";
    if (window.matchMedia("(display-mode: standalone)").matches) return "standalone";
  } catch {
    // 判定できないときは通常のブラウザとして扱う
  }
  return "browser";
}

function rememberDiagnostic(reason: "network_error" | "api_error") {
  try {
    sessionStorage.setItem(DIAG_KEY, reason);
  } catch {
    // 保存できない環境では診断を送らない
  }
}

function flushDiagnostic() {
  let reason: string | null = null;
  try {
    reason = sessionStorage.getItem(DIAG_KEY);
  } catch {
    return;
  }
  if (reason !== "network_error" && reason !== "api_error") return;
  try {
    sessionStorage.removeItem(DIAG_KEY);
  } catch {
    return;
  }
  void fetch("/api/auth/device/diagnostic", {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "X-Zaiko-Display-Mode": displayMode(),
    },
    body: JSON.stringify({ reason }),
  }).catch(() => {
    try {
      sessionStorage.setItem(DIAG_KEY, reason as string);
    } catch {
      // ignore
    }
  });
}

export function fetchDeviceStatus(): Promise<Response> {
  const now = Date.now();
  if (recent && now - recent.at < RECENT_MS) {
    return Promise.resolve(recent.response.clone());
  }
  if (!inflight) {
    inflight = fetch("/api/auth/device/status", {
      credentials: "include",
      cache: "no-store",
      headers: { "X-Zaiko-Display-Mode": displayMode() },
    })
      .then((response) => {
        if (response.ok) flushDiagnostic();
        else {
          rememberDiagnostic("api_error");
          flushDiagnostic();
        }
        recent = { at: Date.now(), response: response.clone() };
        return response;
      })
      .catch((error: unknown) => {
        rememberDiagnostic("network_error");
        throw error;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight.then((response) => response.clone());
}
