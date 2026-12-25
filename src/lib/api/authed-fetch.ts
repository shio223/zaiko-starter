/**
 * 業務 API 向け fetch（解除トークンをヘッダー付与）
 * 401 のときはカスタムイベントで再ロックを促す
 *
 * 解除トークンは publishUnlockToken で同期的に公開する。
 * React の useEffect 順に依存しないよう、値本体をモジュールに保持する。
 * 再読み込み後は HttpOnly Cookie が送られるため、ヘッダーが無くてもよい。
 */

let unlockTokenValue: string | null = null;

/** 通信再試行中は同じ操作キーを維持する */
const pendingMutationKeys = new Map<string, string>();

function mutationFingerprint(method: string, input: RequestInfo | URL, body: BodyInit | null | undefined): string {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (typeof body === "string") return `${method} ${url} ${body}`;
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const parts: string[] = [];
    body.forEach((value, key) => {
      if (typeof value === "string") parts.push(`${key}=${value}`);
    });
    return `${method} ${url} ${parts.join("&")}`;
  }
  return `${method} ${url}`;
}

function nextMutationKey(fingerprint: string): string {
  const existing = pendingMutationKeys.get(fingerprint);
  if (existing) return existing;
  const key = crypto.randomUUID();
  pendingMutationKeys.set(fingerprint, key);
  return key;
}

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
  const method = (init.method ?? "GET").toUpperCase();
  const mutating = method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE";
  const fingerprint = mutating ? mutationFingerprint(method, input, init.body) : "";
  if (mutating && !headers.has("Idempotency-Key")) {
    headers.set("Idempotency-Key", nextMutationKey(fingerprint));
  }

  try {
    const res = await fetch(input, {
      ...init,
      headers,
      credentials: "include",
      cache: "no-store",
    });

    if (mutating && (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 409))) {
      pendingMutationKeys.delete(fingerprint);
    }

    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("zaiko:auth-required"));
    }

    return res;
  } catch (error) {
    throw error;
  }
}
