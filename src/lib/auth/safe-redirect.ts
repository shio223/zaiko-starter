/**
 * ログイン後のリダイレクト先を同一オリジン内の安全なパスに制限する
 */

const FALLBACK_PATH = "/";

/**
 * next クエリなどを検証し、許可された相対パスだけ返す。
 * 外部 URL・プロトコル相対（//evil.com）・不正値は拒否する。
 */
export function getSafeRedirectPath(
  candidate: string | null | undefined,
  fallback: string = FALLBACK_PATH
): string {
  if (!candidate) {
    return fallback;
  }

  const trimmed = candidate.trim();
  if (!trimmed.startsWith("/")) {
    return fallback;
  }
  if (trimmed.startsWith("//")) {
    return fallback;
  }
  if (trimmed.includes("://")) {
    return fallback;
  }
  if (trimmed.includes("\\")) {
    return fallback;
  }

  return trimmed;
}
