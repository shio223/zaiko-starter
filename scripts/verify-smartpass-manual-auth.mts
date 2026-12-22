/**
 * SmartPass手入力の端末権限を、書き込みなしで確認する。
 *
 *   node --experimental-strip-types --import ./scripts/smartpass-ts-loader.mjs \
 *     scripts/verify-smartpass-manual-auth.mts
 */
import { smartpassManualEditAllowed } from "../src/lib/smartpass/manual-permission.ts";

let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log("OK", message);
    return;
  }
  failed += 1;
  console.error("FAIL", message);
}

assert(
  smartpassManualEditAllowed({
    status: "active",
    accessMode: "standard",
    ownershipType: "shared",
    admin: false,
  }),
  "登録済みの共用端末は管理者でなくても編集できる"
);

assert(
  smartpassManualEditAllowed({
    status: "active",
    accessMode: "standard",
    ownershipType: "personal",
    admin: true,
  }),
  "管理者の個人端末は通常モードで編集できる"
);

assert(
  !smartpassManualEditAllowed({
    status: "active",
    accessMode: "standard",
    ownershipType: "personal",
    admin: false,
  }),
  "管理者でない個人端末は編集できない"
);

assert(
  !smartpassManualEditAllowed({
    status: "active",
    accessMode: "schedule_display",
    ownershipType: "shared",
    admin: true,
  }),
  "閲覧専用端末は共用でも管理者でも編集できない"
);

assert(
  !smartpassManualEditAllowed({
    status: "revoked",
    accessMode: "standard",
    ownershipType: "shared",
    admin: true,
  }),
  "登録解除済み端末は編集できない"
);

assert(
  !smartpassManualEditAllowed({
    status: null,
    accessMode: null,
    ownershipType: null,
    admin: true,
  }),
  "未登録端末は管理者セッションだけでは編集できない"
);

if (failed > 0) {
  console.error(`failed ${failed}`);
  process.exit(1);
}
console.log("verify-smartpass-manual-auth: ok");
