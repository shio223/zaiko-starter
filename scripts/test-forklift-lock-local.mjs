/**
 * フォークリフトロック判定のローカル単体確認（サーバー不要）
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// TS を直接 import できないため、同等ロジックをここに複製して契約を固定する
function isForkliftLockEnabled(device) {
  if (!device) return true;
  return device.forklift_lock_enabled !== false;
}

const cases = [
  [null, true, "null device"],
  [{}, true, "missing field"],
  [{ forklift_lock_enabled: null }, true, "null field"],
  [{ forklift_lock_enabled: undefined }, true, "undefined field"],
  [{ forklift_lock_enabled: true }, true, "explicit true"],
  [{ forklift_lock_enabled: false }, false, "explicit false"],
];

for (const [device, expected, label] of cases) {
  assert.equal(isForkliftLockEnabled(device), expected, label);
}

console.log("PASS forklift-lock safe-default cases:", cases.length);

// ソースにヘルパーが存在することを確認
const fs = await import("node:fs");
const helper = fs.readFileSync(path.join(root, "src/lib/device-auth/forklift-lock.ts"), "utf8");
assert.match(helper, /forklift_lock_enabled !== false/);
assert.match(
  fs.readFileSync(path.join(root, "supabase/migrations/035_forklift_lock_enabled.sql"), "utf8"),
  /forklift_lock_enabled BOOLEAN NOT NULL DEFAULT true/
);
assert.match(
  fs.readFileSync(path.join(root, "src/lib/device-auth/api-guard.ts"), "utf8"),
  /!isForkliftLockEnabled\(cookieDevice\)/
);
assert.match(
  fs.readFileSync(path.join(root, "src/lib/device-auth/service.ts"), "utf8"),
  /setDeviceForkliftLockEnabled/
);
assert.match(
  fs.readFileSync(path.join(root, "src/app/api/auth/device/status/route.ts"), "utf8"),
  /forkliftLockEnabled/
);
const serviceSrc = fs.readFileSync(path.join(root, "src/lib/device-auth/service.ts"), "utf8");
assert.match(serviceSrc, /export function deviceRequiresPasswordUnlock/);
assert.match(
  serviceSrc,
  /deviceRequiresPasswordUnlock\([\s\S]*?return false;/
);
assert.doesNotMatch(
  serviceSrc.slice(
    serviceSrc.indexOf("export async function attemptUnlock"),
    serviceSrc.indexOf("export type PasswordUnlockResult")
  ),
  /requires_password|unlock_password_required/
);
console.log("PASS source contracts");
