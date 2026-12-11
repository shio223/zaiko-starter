/**
 * 業務 API 向け fetch（解除トークンをヘッダー付与）
 * 401 のときはカスタムイベントで再ロックを促す
 *
 * 解除トークンは publishUnlockToken で同期的に公開する。
 * React の useEffect 順に依存しないよう、値本体をモジュールに保持する。
 * 再読み込み後は HttpOnly Cookie が送られるため、ヘッダーが無くてもよい。
 */

let unlockTokenValue: string | null = null;

export const COOKIE_UNLOCK_MARKER = "cookie";

/** 解除トークンを業務 fetch から参照可能にする（render 外・イベントハンドラ／layout effect から呼ぶ） */
export function publishUnlockToken(token: string | null): void {
  unlockTokenValue = token && token !== COOKIE_UNLOCK_MARKER ? token : null;
}

export function getUnlockToken(): string | null {
  return unlockTokenValue;
}

/** @deprecated publishUnlockToken を使用。互換のため provider 形式も受け付ける */
export function setUnlockTokenProvider(provider: (() => string | null) | null): void {
  if (!provider) {
    unlockTokenValue = null;
    return;
  }
  unlockTokenValue = provider();
}

export async function authedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = unlockTokenValue;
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
