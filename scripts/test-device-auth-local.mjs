/**
 * ローカル端末認証のスモーク（メモリ店舗）
 * 使い方: DEVICE_AUTH_DEV_STORE=1 の dev server 起動後に node scripts/test-device-auth-local.mjs
 */
const BASE = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function json(res) {
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, headers: res.headers };
}

async function main() {
  const results = [];

  // 未登録 status
  {
    const r = await json(await fetch(`${BASE}/api/auth/device/status`, { cache: "no-store" }));
    assert(r.status === 200, `status expected 200 got ${r.status}`);
    assert(r.body.registered === false, "expected unregistered");
    results.push("未登録 status: OK");
  }

  // 登録コード発行（dev のみ）
  const issue = await json(
    await fetch(`${BASE}/api/auth/device/dev/issue-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({
        ownershipType: "personal",
        externalLineNumber: "0312345678",
      }),
    })
  );
  assert(issue.status === 200, `issue-code failed: ${issue.status} ${JSON.stringify(issue.body)}`);
  const code = issue.body.code;
  assert(typeof code === "string" && code.length >= 6, "code missing");
  results.push("登録コード発行: OK");

  // 端末登録
  const register = await fetch(`${BASE}/api/auth/device/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({
      ownershipType: "personal",
      externalLineNumber: "0312345678",
      deviceType: "smartphone",
      registrationCode: code,
    }),
  });
  const regBody = await register.json();
  assert(register.status === 200, `register failed: ${register.status} ${JSON.stringify(regBody)}`);
  const setCookie = register.headers.getSetCookie?.() ?? [];
  const cookie = setCookie.find((c) => c.startsWith("zaiko_device="));
  assert(cookie, "device cookie missing");
  let deviceCookie = cookie.split(";")[0];
  results.push("外線番号端末登録: OK");

  // コード再利用禁止
  const reuse = await json(
    await fetch(`${BASE}/api/auth/device/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: deviceCookie,
      },
      body: JSON.stringify({
        ownershipType: "personal",
        externalLineNumber: "0312345678",
        deviceType: "smartphone",
        registrationCode: code,
      }),
    })
  );
  assert(reuse.status >= 400, "reuse should fail");
  results.push("登録コード再利用防止: OK");

  // ロック中の BFF 拒否
  const lockedBff = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(lockedBff.status === 401, `locked BFF expected 401 got ${lockedBff.status}`);
  results.push("ロック中 API 拒否: OK");

  // 不正解 unlock（1回）
  const wrong = await json(
    await fetch(`${BASE}/api/auth/device/unlock`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: deviceCookie,
      },
      body: JSON.stringify({ vehicle: "delivery", x: 0.5, y: 0.28 }),
    })
  );
  assert(wrong.status === 200, "wrong unlock should return 200 with matched:false");
  assert(wrong.body.matched === false, "expected unmatched");
  assert(!wrong.body.requiresPassword, "1回目でパスワード要求しない");
  results.push("不正解判定: OK");

  // 正解 unlock（失敗回数リセット後の通常経路）
  const okRes = await fetch(`${BASE}/api/auth/device/unlock`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE,
      Cookie: deviceCookie,
    },
    body: JSON.stringify({ vehicle: "forklift", x: 0.5, y: 0.28 }),
  });
  const ok = await json(okRes);
  const rotated = (okRes.headers.getSetCookie?.() ?? []).find((c) =>
    c.startsWith("zaiko_device=")
  );
  if (rotated) {
    deviceCookie = rotated.split(";")[0];
  }
  assert(ok.status === 200 && ok.body.matched === true, `correct unlock failed ${JSON.stringify(ok.body)}`);
  assert(typeof ok.body.unlockToken === "string", "unlockToken missing");
  results.push("正解判定: OK");

  // 解除後 BFF
  const unlockedBff = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: {
        Cookie: deviceCookie,
        "X-Unlock-Token": ok.body.unlockToken,
      },
      cache: "no-store",
    })
  );
  assert(unlockedBff.status === 200, `unlocked BFF expected 200 got ${unlockedBff.status}`);
  results.push("解除後 BFF: OK");

  // 手動ロック
  const lock = await json(
    await fetch(`${BASE}/api/auth/device/lock`, {
      method: "POST",
      headers: {
        Origin: BASE,
        Cookie: deviceCookie,
        "X-Unlock-Token": ok.body.unlockToken,
      },
    })
  );
  assert(lock.status === 200, "lock failed");
  results.push("手動ロック: OK");

  // 5 回失敗 → パスワード要求（待機時間なし）
  let fifth = null;
  for (let i = 0; i < 5; i++) {
    fifth = await json(
      await fetch(`${BASE}/api/auth/device/unlock`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE,
          Cookie: deviceCookie,
        },
        body: JSON.stringify({ vehicle: "delivery", x: 0.1, y: 0.1 }),
      })
    );
  }
  assert(fifth.status === 200, "5回目は 200");
  assert(fifth.body.requiresPassword === true, "5回失敗でパスワード要求");
  results.push("5回失敗→パスワード要求: OK");

  const statusPw = await json(
    await fetch(`${BASE}/api/auth/device/status`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(statusPw.body.requiresPassword === true, "status でも requiresPassword");
  results.push("再読込相当の status 維持: OK");

  // パスワード必須中はイラスト正解でも不可
  const blockedCorrect = await json(
    await fetch(`${BASE}/api/auth/device/unlock`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: deviceCookie,
      },
      body: JSON.stringify({ vehicle: "forklift", x: 0.5, y: 0.28 }),
    })
  );
  assert(blockedCorrect.body.requiresPassword === true, "パスワード必須中のイラスト正解は不可");
  results.push("パスワード必須中のイラスト拒否: OK");

  // 誤パスワードは拒否（実アカウント成功は本番相当の資格情報が必要なため未検証）
  const badPw = await json(
    await fetch(`${BASE}/api/auth/device/unlock-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: deviceCookie,
      },
      body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password" }),
    })
  );
  assert(badPw.status === 401 || badPw.status === 403, `bad password expected 401/403 got ${badPw.status}`);
  results.push("パスワード誤り拒否: OK");

  // 共用端末
  const sharedIssue = await json(
    await fetch(`${BASE}/api/auth/device/dev/issue-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({
        ownershipType: "shared",
        deviceLabel: "倉庫iPad-1",
      }),
    })
  );
  assert(sharedIssue.status === 200, "shared issue failed");
  const sharedReg = await json(
    await fetch(`${BASE}/api/auth/device/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({
        ownershipType: "shared",
        deviceType: "tablet",
        deviceLabel: "倉庫iPad-1",
        registrationCode: sharedIssue.body.code,
      }),
    })
  );
  assert(sharedReg.status === 200, `shared register failed ${JSON.stringify(sharedReg.body)}`);
  results.push("共用端末登録: OK");

  console.log(results.map((r) => `✔ ${r}`).join("\n"));
  console.log("ALL PASS");
}

main().catch((err) => {
  console.error("FAIL:", err.message);
  process.exit(1);
});
