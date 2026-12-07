/**
 * 管理者端末管理のローカルスモーク
 * DEVICE_AUTH_DEV_STORE=1 の dev server 起動後に実行
 */
const BASE = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const ADMIN_EMAIL = process.env.DEVICE_AUTH_DEV_ADMIN_EMAIL ?? "admin@local.dev";
const ADMIN_PASSWORD = process.env.DEVICE_AUTH_DEV_ADMIN_PASSWORD ?? "admin-local-dev";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function json(res) {
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, headers: res.headers };
}

async function main() {
  const results = [];

  // 未認証で管理 API 拒否
  const denied = await json(await fetch(`${BASE}/api/admin/devices`, { cache: "no-store" }));
  assert(denied.status === 401 || denied.status === 403, `unauth devices expected 401/403 got ${denied.status}`);
  results.push("未認証管理API拒否: OK");

  // 一般っぽい資格情報（DEV 管理者以外）は拒否
  const staff = await json(
    await fetch(`${BASE}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ email: "staff@example.com", password: "wrong" }),
    })
  );
  assert(staff.status === 401 || staff.status === 403 || staff.status === 503, "staff login should fail");
  results.push("非管理者ログイン拒否: OK");

  // DEV 管理者ログイン
  const loginRes = await fetch(`${BASE}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  const login = await json(loginRes);
  assert(login.status === 200, `admin login failed ${login.status} ${JSON.stringify(login.body)}`);
  const setCookie = loginRes.headers.getSetCookie?.() ?? [];
  const adminCookie = setCookie
    .map((c) => c.split(";")[0])
    .filter((c) => c.startsWith("zaiko_admin_dev="))
    .join("; ");
  assert(adminCookie.includes("zaiko_admin_dev="), "dev admin cookie missing");
  results.push("管理者ログイン: OK");

  // 端末一覧
  const list = await json(
    await fetch(`${BASE}/api/admin/devices`, {
      headers: { Cookie: adminCookie },
      cache: "no-store",
    })
  );
  assert(list.status === 200, `devices list ${list.status}`);
  assert(list.body.summary, "summary missing");
  results.push("端末一覧: OK");

  // 登録コード発行
  const issued = await json(
    await fetch(`${BASE}/api/admin/registration-codes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        ownershipType: "personal",
        externalLineNumber: "0311119999",
        deviceType: "smartphone",
      }),
    })
  );
  assert(issued.status === 200, `issue ${issued.status} ${JSON.stringify(issued.body)}`);
  assert(issued.body.code && issued.body.id, "code/id missing");
  results.push("登録コード発行: OK");

  // QR PNG
  const qr = await fetch(
    `${BASE}/api/admin/registration-codes/qr?claimId=${encodeURIComponent(issued.body.id)}`,
    { headers: { Cookie: adminCookie }, cache: "no-store" }
  );
  assert(qr.status === 200, `qr ${qr.status}`);
  assert((qr.headers.get("content-type") || "").includes("image/png"), "qr not png");
  results.push("QR発行: OK");

  // claim プリフィル（平文コードは POST のみ）
  const claim = await json(
    await fetch(`${BASE}/api/auth/device/registration-claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ claimId: issued.body.id }),
    })
  );
  assert(claim.status === 200, `claim ${claim.status}`);
  assert(claim.body.externalLineNumber === "0311119999", "prefill line");
  assert(claim.body.registrationCode === issued.body.code, "claim code mismatch");
  results.push("QRクレーム解決: OK");

  // コード無効化
  const revoked = await json(
    await fetch(`${BASE}/api/admin/registration-codes?id=${encodeURIComponent(issued.body.id)}`, {
      method: "DELETE",
      headers: { Origin: BASE, Cookie: adminCookie },
    })
  );
  assert(revoked.status === 200 && revoked.body.ok === true, "revoke code failed");
  results.push("コード無効化: OK");

  // ログアウト
  const logout = await json(
    await fetch(`${BASE}/api/admin/logout`, {
      method: "POST",
      headers: { Origin: BASE, Cookie: adminCookie },
    })
  );
  assert(logout.status === 200, "logout failed");
  results.push("管理者ログアウト: OK");

  console.log(results.map((r) => `✔ ${r}`).join("\n"));
  console.log("ALL PASS");
}

main().catch((err) => {
  console.error("FAIL:", err.message);
  process.exit(1);
});
