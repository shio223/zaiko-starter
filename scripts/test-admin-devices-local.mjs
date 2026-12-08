/**
 * 管理者端末管理のローカルスモーク（共通登録コード運用）
 * DEVICE_AUTH_DEV_STORE=1 の next dev 起動後に実行
 */
const BASE = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
const ADMIN_EMAIL = process.env.DEVICE_AUTH_DEV_ADMIN_EMAIL ?? "admin@local.dev";
const ADMIN_PASSWORD = process.env.DEVICE_AUTH_DEV_ADMIN_PASSWORD ?? "admin-local-dev";
const SHARED_CODE = (process.env.DEVICE_REGISTRATION_SHARED_CODE ?? "").trim();
if (!SHARED_CODE) {
  console.error("FAIL: DEVICE_REGISTRATION_SHARED_CODE is required (do not hardcode)");
  process.exit(1);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function json(res) {
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, headers: res.headers };
}

async function main() {
  const results = [];

  {
    const reset = await json(
      await fetch(`${BASE}/api/auth/device/dev/reset`, {
        method: "POST",
        headers: { Origin: BASE },
      })
    );
    assert(reset.status === 200 && reset.body.ok === true, `dev reset failed ${reset.status}`);
    results.push("DEV リセット: OK");
  }

  const denied = await json(await fetch(`${BASE}/api/admin/devices`, { cache: "no-store" }));
  assert(denied.status === 401 || denied.status === 403, `unauth devices expected 401/403 got ${denied.status}`);
  results.push("未認証管理API拒否: OK");

  const staff = await json(
    await fetch(`${BASE}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ email: "staff@example.com", password: "wrong" }),
    })
  );
  assert(staff.status === 401 || staff.status === 403 || staff.status === 503, "staff login should fail");
  results.push("非管理者ログイン拒否: OK");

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

  // 都度発行・QR 廃止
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
        externalLineNumber: "21",
        deviceType: "smartphone",
      }),
    })
  );
  assert(issued.status === 410, `issue expected 410 got ${issued.status}`);
  results.push("都度コード発行廃止(410): OK");

  const qr = await fetch(`${BASE}/api/admin/registration-codes/qr?claimId=dummy`, {
    headers: { Cookie: adminCookie },
    cache: "no-store",
  });
  assert(qr.status === 410, `qr expected 410 got ${qr.status}`);
  results.push("QR発行廃止(410): OK");

  const claim = await json(
    await fetch(`${BASE}/api/auth/device/registration-claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ claimId: "dummy" }),
    })
  );
  assert(claim.status === 410, `claim expected 410 got ${claim.status}`);
  results.push("QRクレーム廃止(410): OK");

  // 登録して一覧・解除
  const reg = await fetch(`${BASE}/api/auth/device/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({
      ownershipType: "personal",
      externalLineNumber: "24",
      deviceType: "smartphone",
      registrationCode: SHARED_CODE,
    }),
  });
  const regBody = await reg.json();
  assert(reg.status === 200, `register for admin test failed ${JSON.stringify(regBody)}`);
  results.push("管理テスト用端末登録: OK");

  const list = await json(
    await fetch(`${BASE}/api/admin/devices`, {
      headers: { Cookie: adminCookie },
      cache: "no-store",
    })
  );
  assert(list.status === 200, `devices list ${list.status}`);
  assert(list.body.summary, "summary missing");
  const target = (list.body.devices ?? []).find(
    (d) =>
      d.status === "active" &&
      d.ownershipType === "personal" &&
      d.externalLineNumber === "24" &&
      d.registeredDisplayName === "内海"
  );
  assert(target, `expected 内線24/内海 in list: ${JSON.stringify(list.body.devices)}`);
  results.push("端末一覧に内線・氏名: OK");

  const revoked = await json(
    await fetch(`${BASE}/api/admin/devices/${target.id}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: adminCookie,
      },
      body: JSON.stringify({ reason: "ローカル検証の登録解除" }),
    })
  );
  assert(revoked.status === 200, `revoke device failed ${revoked.status} ${JSON.stringify(revoked.body)}`);
  results.push("管理者による登録解除: OK");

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
