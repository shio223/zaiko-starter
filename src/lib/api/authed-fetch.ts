/**
 * 業務 API 向け fetch（解除トークンをヘッダー付与）
 * 401 のときはカスタムイベントで再ロックを促す
 */

let unlockTokenProvider: (() => string | null) | null = null;

export function setUnlockTokenProvider(provider: () => string | null): void {
  unlockTokenProvider = provider;
}

export async function authedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = unlockTokenProvider?.() ?? null;
  if (token) {
    headers.set("X-Unlock-Token", token);
  }
  if (!headers.has("Content-Type") && init.body && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(input, {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
  });

  if (res.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("zaiko:auth-required"));
  }

  return res;
}
