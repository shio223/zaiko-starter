/**
 * API 認証のローカル検証（本番業務データへの書き込みなし）
 *
 * 使い方: 開発サーバー起動後に
 *   node scripts/verify-api-auth.mjs
 *
 * 未ログイン・不正 Origin のみ検証する。許可ユーザーの成功パスは手動確認。
 */
const BASE = process.env.VERIFY_BASE_URL ?? "http://127.0.0.1:3000";

const ENDPOINTS = [
  "/api/inventory/transactions",
  "/api/keyence/import",
  "/api/inventory/counts/00000000-0000-0000-0000-000000000000/complete",
];

async function post(path, { origin, cookie } = {}) {
  const headers = {
    "Content-Type": "application/json",
  };
  if (origin) {
    headers.Origin = origin;
  }
  if (cookie) {
    headers.Cookie = cookie;
  }

  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  });

  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  return { status: res.status, body };
}

function assert(cond, message) {
  if (!cond) {
    throw new Error(message);
  }
}

async function main() {
  console.log(`verify-api-auth against ${BASE}`);

  for (const path of ENDPOINTS) {
    const noAuth = await post(path, { origin: BASE });
    assert(
      noAuth.status === 401,
      `${path}: expected 401 without session, got ${noAuth.status} ${JSON.stringify(noAuth.body)}`
    );
    assert(
      !JSON.stringify(noAuth.body ?? {}).toLowerCase().includes("service"),
      `${path}: error body must not leak service_role`
    );
    console.log(`OK 401 unauthenticated: ${path}`);

    const badOrigin = await post(path, {
      origin: "https://evil.example",
      cookie: "sb-fake=1",
    });
    // 偽 Cookie は getUser 失敗 → 401。実セッションがあっても Origin 不一致なら 403。
    assert(
      badOrigin.status === 401 || badOrigin.status === 403,
      `${path}: expected 401/403 for bad origin/cookie, got ${badOrigin.status}`
    );
    console.log(`OK blocked bad origin/cookie (${badOrigin.status}): ${path}`);
  }

  const loginGone = await fetch(`${BASE}/api/auth/login`, { method: "POST" });
  assert(loginGone.status === 410, `login API should remain 410, got ${loginGone.status}`);
  console.log("OK login API stays 410 (auth not required)");

  const logoutCsrf = await post("/api/auth/logout", {
    origin: "https://evil.example",
  });
  assert(
    logoutCsrf.status === 403,
    `logout CSRF expected 403, got ${logoutCsrf.status}`
  );
  console.log("OK logout rejects cross-origin");

  console.log("\nAll automated checks passed.");
  console.log("Manual: login as allowed user → call APIs from the UI.");
  console.log("Manual: non-allowed / disabled user → expect 403 on business APIs.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
