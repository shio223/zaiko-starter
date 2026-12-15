/**
 * ローカル端末認証のスモーク（メモリ店舗・共通登録コード）
 * 使い方: DEVICE_AUTH_DEV_STORE=1 かつ DEVICE_REGISTRATION_SHARED_CODE 設定の
 *         next dev 起動後に node scripts/test-device-auth-local.mjs
 */
const BASE = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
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

  {
    const r = await json(await fetch(`${BASE}/api/auth/device/status`, { cache: "no-store" }));
    assert(r.status === 200, `status expected 200 got ${r.status}`);
    assert(r.body.registered === false, "expected unregistered");
    results.push("未登録 status: OK");
  }

  {
    const ext = await json(
      await fetch(`${BASE}/api/auth/device/extensions`, { cache: "no-store" })
    );
    assert(ext.status === 200, `extensions ${ext.status}`);
    const list = ext.body.extensions ?? [];
    assert(list.some((e) => e.extension === "21" && e.displayName === "健吾"), "内線21マスタ");
    assert(list.some((e) => e.extension === "55" && e.kind === "free_name"), "内線55 free_name");
    assert(!JSON.stringify(ext.body).includes(SHARED_CODE), "extensions に共通コードを出さない");
    results.push("内線マスタ API: OK");
  }

  // 誤コード拒否
  {
    const bad = await json(
      await fetch(`${BASE}/api/auth/device/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE },
        body: JSON.stringify({
          ownershipType: "personal",
          externalLineNumber: "21",
          deviceType: "smartphone",
          registrationCode: "0000",
        }),
      })
    );
    assert(bad.status >= 400, "wrong code should fail");
    results.push("誤コード拒否: OK");
  }

  // 未知内線拒否
  {
    const unknown = await json(
      await fetch(`${BASE}/api/auth/device/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE },
        body: JSON.stringify({
          ownershipType: "personal",
          externalLineNumber: "99",
          deviceType: "smartphone",
          registrationCode: SHARED_CODE,
        }),
      })
    );
    assert(unknown.status >= 400, "unknown extension should fail");
    results.push("未登録内線拒否: OK");
  }

  // 個人端末（fixed: 21 → 健吾）
  const register = await fetch(`${BASE}/api/auth/device/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({
      ownershipType: "personal",
      externalLineNumber: "21",
      deviceType: "smartphone",
      registrationCode: SHARED_CODE,
    }),
  });
  const regBody = await register.json();
  assert(register.status === 200, `register failed: ${register.status} ${JSON.stringify(regBody)}`);
  const setCookie = register.headers.getSetCookie?.() ?? [];
  const cookie = setCookie.find((c) => c.startsWith("zaiko_device="));
  assert(cookie, "device cookie missing");
  let deviceCookie = cookie.split(";")[0];
  results.push("個人端末登録(内線21): OK");

  // 共通コード再利用可
  const reuse = await json(
    await fetch(`${BASE}/api/auth/device/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({
        ownershipType: "personal",
        externalLineNumber: "22",
        deviceType: "tablet",
        registrationCode: SHARED_CODE,
      }),
    })
  );
  assert(reuse.status === 200, `shared code reuse failed ${JSON.stringify(reuse.body)}`);
  results.push("共通コード再利用: OK");

  // レート枠を空ける（否定系の試行で消費したため。端末 Cookie は維持）
  {
    const reset = await json(
      await fetch(`${BASE}/api/auth/device/dev/reset`, {
        method: "POST",
        headers: { Origin: BASE },
      })
    );
    assert(reset.status === 200, "mid reset failed");
  }

  // 55 は氏名必須
  {
    const noName = await json(
      await fetch(`${BASE}/api/auth/device/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE },
        body: JSON.stringify({
          ownershipType: "personal",
          externalLineNumber: "55",
          deviceType: "smartphone",
          registrationCode: SHARED_CODE,
        }),
      })
    );
    assert(noName.status >= 400, "55 without name should fail");
    results.push("55氏名必須: OK");
  }

  // 55 複数端末可
  for (const name of ["臨時A", "臨時B"]) {
    const r = await json(
      await fetch(`${BASE}/api/auth/device/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE },
        body: JSON.stringify({
          ownershipType: "personal",
          externalLineNumber: "55",
          personalDisplayName: name,
          deviceType: "smartphone",
          registrationCode: SHARED_CODE,
        }),
      })
    );
    assert(r.status === 200, `55 register ${name} failed ${JSON.stringify(r.body)}`);
  }
  results.push("55複数端末: OK");

  // 最初に登録した端末 Cookie 用に 21 を再登録（mid reset で消えたため）
  {
    const rereg = await fetch(`${BASE}/api/auth/device/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({
        ownershipType: "personal",
        externalLineNumber: "21",
        deviceType: "smartphone",
        registrationCode: SHARED_CODE,
      }),
    });
    const body = await rereg.json();
    assert(rereg.status === 200, `re-register 21 failed ${JSON.stringify(body)}`);
    const setCookie = rereg.headers.getSetCookie?.() ?? [];
    const cookie = setCookie.find((c) => c.startsWith("zaiko_device="));
    assert(cookie, "device cookie missing after re-register");
    deviceCookie = cookie.split(";")[0];
  }

  // ロック中の BFF 拒否
  const lockedBff = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(lockedBff.status === 401, `locked BFF expected 401 got ${lockedBff.status}`);
  results.push("ロック中 API 拒否: OK");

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
  assert(fifth.body.matched === false, "5回失敗でも matched false");
  assert(fifth.body.requiresPassword !== true, "5回失敗でもパスワード要求しない");
  results.push("5回失敗→フォークリフト再挑戦可: OK");

  const statusPw = await json(
    await fetch(`${BASE}/api/auth/device/status`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(statusPw.body.requiresPassword !== true, "status でも requiresPassword なし");
  results.push("再読込相当の status: パスワード不要: OK");

  const afterFailCorrect = await json(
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
  assert(
    afterFailCorrect.status === 200 && afterFailCorrect.body.matched === true,
    `失敗後の正解解除に失敗 ${JSON.stringify(afterFailCorrect.body)}`
  );
  results.push("失敗累積後もイラスト正解で解除: OK");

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
  // パスワード切替廃止後は not_required(409) 等で拒否（画面からは到達しない）
  assert(
    badPw.status === 400 ||
      badPw.status === 401 ||
      badPw.status === 403 ||
      badPw.status === 409,
    `bad password expected 400/401/403/409 got ${badPw.status}`
  );
  results.push("unlock-password 経路の拒否: OK");

  const sharedReg = await json(
    await fetch(`${BASE}/api/auth/device/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({
        ownershipType: "shared",
        deviceType: "tablet",
        deviceLabel: "倉庫iPad-1",
        registrationCode: SHARED_CODE,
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
