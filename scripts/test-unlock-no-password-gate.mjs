/**
 * イラスト解除の失敗回数によるパスワード切替廃止の回帰テスト（DEV メモリ店舗）
 * 前提: DEVICE_AUTH_DEV_STORE=1 の next dev が TEST_BASE_URL で起動していること
 */
const BASE = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3020";
const SHARED_CODE = (process.env.DEVICE_REGISTRATION_SHARED_CODE ?? "").trim();
if (!SHARED_CODE) {
  console.error("FAIL: DEVICE_REGISTRATION_SHARED_CODE is required");
  process.exit(1);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function json(res) {
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, headers: res.headers };
}

function pickCookie(res, name) {
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const hit = setCookie.find((c) => c.startsWith(`${name}=`));
  return hit ? hit.split(";")[0] : null;
}

async function failUnlock(deviceCookie, n) {
  let last = null;
  for (let i = 0; i < n; i++) {
    last = await json(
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
    assert(last.status === 200, `${i + 1}回目 status ${last.status}`);
    assert(last.body.matched === false, `${i + 1}回目 matched`);
    assert(last.body.requiresPassword !== true, `${i + 1}回目 requiresPassword`);
  }
  return last;
}

async function main() {
  const results = [];

  const reset = await json(
    await fetch(`${BASE}/api/auth/device/dev/reset`, {
      method: "POST",
      headers: { Origin: BASE },
    })
  );
  assert(reset.status === 200 && reset.body.ok === true, "dev reset");
  results.push("DEV リセット");

  const regRes = await fetch(`${BASE}/api/auth/device/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({
      ownershipType: "shared",
      deviceType: "tablet",
      registrationCode: SHARED_CODE,
      deviceLabel: "unlock-no-pw-gate",
    }),
  });
  const reg = await json(regRes);
  assert(reg.status === 200, `register ${JSON.stringify(reg.body)}`);
  let deviceCookie = pickCookie(regRes, "zaiko_device");
  assert(deviceCookie, "device cookie");
  results.push("端末登録");

  for (const n of [1, 5, 10, 20]) {
    await failUnlock(deviceCookie, n);
    const status = await json(
      await fetch(`${BASE}/api/auth/device/status`, {
        headers: { Cookie: deviceCookie },
        cache: "no-store",
      })
    );
    assert(status.body.requiresPassword !== true, `${n}回後 status requiresPassword`);
    assert(status.body.unlocked !== true, `${n}回後は未解除`);
    results.push(`${n}回失敗→再挑戦可・パスワード画面なし`);

    // カウンタをリセットするため正解解除→手動ロック
    const ok = await json(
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
    assert(ok.status === 200 && ok.body.matched === true, `${n}回後の正解解除失敗`);
    const unlockToken = ok.body.unlockToken;
    await json(
      await fetch(`${BASE}/api/auth/device/lock`, {
        method: "POST",
        headers: {
          Origin: BASE,
          Cookie: deviceCookie,
          "X-Unlock-Token": unlockToken,
        },
      })
    );
    results.push(`${n}回失敗後に正解で解除→再ロック`);
  }

  // 連続20回失敗の直後に正解（途中リセットなし）
  await failUnlock(deviceCookie, 20);
  const finalOk = await json(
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
    finalOk.status === 200 && finalOk.body.matched === true,
    `連続20失敗後の正解 ${JSON.stringify(finalOk.body)}`
  );
  results.push("連続20回失敗直後も正解で解除");

  // 未登録は業務API拒否
  const noReg = await json(
    await fetch(`${BASE}/api/bff/products`, { cache: "no-store" })
  );
  assert(noReg.status === 401 || noReg.status === 403, `未登録 BFF ${noReg.status}`);
  results.push("未登録端末の業務API拒否");

  console.log(results.map((r) => `PASS ${r}`).join("\n"));
  console.log("ALL PASS");
}

main().catch((err) => {
  console.error("FAIL:", err.message);
  process.exit(1);
});
