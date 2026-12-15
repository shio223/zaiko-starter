/**
 * フォークリフトロック ON/OFF の結合テスト（DEV メモリ店舗）
 * 前提: DEVICE_AUTH_DEV_STORE=1 の next dev が起動していること
 *
 * 確認内容:
 * - ロックON: 解除なしでは業務API拒否、解除後は許可
 * - ロックOFF: 解除なしでも業務API許可（端末Cookie必須）
 * - OFF→ON: 古い unlock トークンでは回避できない
 * - 閲覧専用: forkliftLock 切替不可 / 書き込み制限維持
 * - 無効化後: 業務API遮断
 */
const BASE = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3020";
const ADMIN_EMAIL = process.env.DEVICE_AUTH_DEV_ADMIN_EMAIL ?? "admin@local.dev";
const ADMIN_PASSWORD = process.env.DEVICE_AUTH_DEV_ADMIN_PASSWORD ?? "admin-local-dev";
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
    results.push("DEV リセット");
  }

  const loginRes = await fetch(`${BASE}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  const login = await json(loginRes);
  assert(login.status === 200, `admin login failed ${login.status}`);
  const adminCookie = pickCookie(loginRes, "zaiko_admin_dev");
  assert(adminCookie, "admin cookie missing");
  results.push("管理者ログイン");

  const regRes = await fetch(`${BASE}/api/auth/device/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({
      ownershipType: "shared",
      deviceType: "tablet",
      registrationCode: SHARED_CODE,
      deviceLabel: "forklift-lock-it",
    }),
  });
  const reg = await json(regRes);
  assert(reg.status === 200, `register failed ${JSON.stringify(reg.body)}`);
  let deviceCookie = pickCookie(regRes, "zaiko_device");
  assert(deviceCookie, "device cookie missing");
  results.push("共用端末登録");

  const statusOn = await json(
    await fetch(`${BASE}/api/auth/device/status`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(statusOn.status === 200, `status ${statusOn.status}`);
  assert(statusOn.body.registered === true, "expected registered");
  assert(statusOn.body.forkliftLockEnabled === true, "default lock should be ON");
  assert(statusOn.body.unlocked !== true, "should be locked");
  results.push("status: 既定ロックON");

  const lockedBff = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(lockedBff.status === 401, `locked BFF expected 401 got ${lockedBff.status}`);
  results.push("ロックON: 業務API拒否");

  const unlockRes = await fetch(`${BASE}/api/auth/device/unlock`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE,
      Cookie: deviceCookie,
    },
    body: JSON.stringify({ vehicle: "forklift", x: 0.5, y: 0.28 }),
  });
  const unlock = await json(unlockRes);
  const rotated = pickCookie(unlockRes, "zaiko_device");
  if (rotated) deviceCookie = rotated;
  assert(unlock.status === 200 && unlock.body.matched === true, `unlock failed ${JSON.stringify(unlock.body)}`);
  const unlockToken = unlock.body.unlockToken;
  assert(typeof unlockToken === "string", "unlockToken missing");
  results.push("ロック解除成功");

  const unlockedBff = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: { Cookie: deviceCookie, "X-Unlock-Token": unlockToken },
      cache: "no-store",
    })
  );
  assert(unlockedBff.status === 200, `unlocked BFF expected 200 got ${unlockedBff.status}`);
  results.push("ロックON+解除: 業務API許可");

  const list = await json(
    await fetch(`${BASE}/api/admin/devices`, {
      headers: { Cookie: adminCookie },
      cache: "no-store",
    })
  );
  assert(list.status === 200, `devices list ${list.status}`);
  const target = (list.body.devices ?? []).find(
    (d) => d.status === "active" && d.deviceLabel === "forklift-lock-it"
  );
  assert(target, "registered device not in admin list");
  assert(target.forkliftLockEnabled === true, "admin list default lock ON");
  results.push("管理一覧: forkliftLockEnabled=true");

  const off = await json(
    await fetch(`${BASE}/api/admin/devices/${target.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: adminCookie,
      },
      body: JSON.stringify({ forkliftLockEnabled: false }),
    })
  );
  assert(off.status === 200 && off.body.forkliftLockEnabled === false, `lock OFF failed ${JSON.stringify(off.body)}`);
  results.push("管理: ロックOFF");

  const statusOff = await json(
    await fetch(`${BASE}/api/auth/device/status`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(statusOff.body.forkliftLockEnabled === false, "status should report lock OFF");
  results.push("status: 再読込なしでロックOFF反映");

  const offBffNoUnlock = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(
    offBffNoUnlock.status === 200,
    `lock OFF BFF without unlock expected 200 got ${offBffNoUnlock.status}`
  );
  results.push("ロックOFF: 解除なしで業務API許可");

  const onAgain = await json(
    await fetch(`${BASE}/api/admin/devices/${target.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: adminCookie,
      },
      body: JSON.stringify({ forkliftLockEnabled: true }),
    })
  );
  assert(onAgain.status === 200 && onAgain.body.forkliftLockEnabled === true, `lock ON failed ${JSON.stringify(onAgain.body)}`);
  results.push("管理: ロックON復帰");

  const staleBff = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: { Cookie: deviceCookie, "X-Unlock-Token": unlockToken },
      cache: "no-store",
    })
  );
  assert(staleBff.status === 401, `stale unlock expected 401 got ${staleBff.status}`);
  results.push("OFF→ON: 古いunlockで回避不可");

  const statusOnAgain = await json(
    await fetch(`${BASE}/api/auth/device/status`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(statusOnAgain.body.forkliftLockEnabled === true, "status lock ON again");
  assert(statusOnAgain.body.unlocked !== true, "should be locked after revoke");
  results.push("status: 再読込なしでロックON反映");

  // 閲覧専用端末
  const displayReg = await fetch(`${BASE}/api/auth/device/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({
      ownershipType: "shared",
      deviceType: "tablet",
      registrationCode: SHARED_CODE,
      deviceLabel: "schedule-display-it",
    }),
  });
  const displayBody = await json(displayReg);
  assert(displayReg.status === 200, `display register failed ${JSON.stringify(displayBody.body)}`);
  const displayCookie = pickCookie(displayReg, "zaiko_device");
  assert(displayCookie, "display device cookie missing");

  const list2 = await json(
    await fetch(`${BASE}/api/admin/devices`, {
      headers: { Cookie: adminCookie },
      cache: "no-store",
    })
  );
  const displayDevice = (list2.body.devices ?? []).find(
    (d) => d.status === "active" && d.deviceLabel === "schedule-display-it"
  );
  assert(displayDevice, "display device missing");

  const enableDisplay = await json(
    await fetch(`${BASE}/api/admin/devices/${displayDevice.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: adminCookie,
      },
      body: JSON.stringify({ scheduleDisplay: true }),
    })
  );
  assert(enableDisplay.status === 200, `scheduleDisplay enable failed ${JSON.stringify(enableDisplay.body)}`);

  const writeDenied = await json(
    await fetch(`${BASE}/api/bff/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: displayCookie,
      },
      body: JSON.stringify({}),
    })
  );
  assert(
    writeDenied.status === 401 || writeDenied.status === 403 || writeDenied.status === 405,
    `schedule_display write should be denied got ${writeDenied.status}`
  );
  results.push("閲覧専用: 書き込み制限維持");

  // 登録解除（無効化相当）
  const revoked = await json(
    await fetch(`${BASE}/api/admin/devices/${target.id}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE,
        Cookie: adminCookie,
      },
      body: JSON.stringify({ reason: "結合テストの登録解除" }),
    })
  );
  assert(revoked.status === 200, `revoke failed ${JSON.stringify(revoked.body)}`);

  const revokedBff = await json(
    await fetch(`${BASE}/api/bff/products`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(revokedBff.status === 401, `revoked BFF expected 401 got ${revokedBff.status}`);
  results.push("登録解除後: 業務API遮断");

  const revokedStatus = await json(
    await fetch(`${BASE}/api/auth/device/status`, {
      headers: { Cookie: deviceCookie },
      cache: "no-store",
    })
  );
  assert(
    revokedStatus.body.registered !== true ||
      revokedStatus.body.unlocked !== true ||
      revokedStatus.body.status === "revoked",
    "revoked status must not allow unlocked access"
  );
  results.push("登録解除後: statusがアクセス不可側");

  console.log(results.map((r) => `PASS ${r}`).join("\n"));
  console.log("ALL PASS");
}

main().catch((err) => {
  console.error("FAIL:", err.message);
  process.exit(1);
});
