/**
 * SmartPass手入力の端末権限を、書き込みなしで確認する。
 *
 *   node --experimental-strip-types --import ./scripts/smartpass-ts-loader.mjs \
 *     scripts/verify-smartpass-manual-auth.mts
 */
import {
  smartpassManualEditAllowed,
  supportChatOperatorAllowed,
} from "../src/lib/smartpass/manual-permission.ts";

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

assert(
  !smartpassManualEditAllowed({
    status: "active",
    accessMode: "standard",
    ownershipType: "personal",
    admin: false,
    seOperator: true,
  }),
  "SE権限だけの個人端末はSmartPassもCSVも使えない"
);

assert(
  smartpassManualEditAllowed({
    status: "active",
    accessMode: "standard",
    ownershipType: "shared",
    admin: false,
    seOperator: true,
  }),
  "共用端末はSE権限があっても共用本来の編集とCSVを維持する"
);

assert(
  smartpassManualEditAllowed({
    status: "active",
    accessMode: "standard",
    ownershipType: "personal",
    admin: true,
    seOperator: true,
  }),
  "管理者の個人端末はSE権限があっても管理者として編集できる"
);

assert(
  !smartpassManualEditAllowed({
    status: "active",
    accessMode: "schedule_display",
    ownershipType: "shared",
    admin: false,
    seOperator: true,
  }),
  "閲覧専用の共用端末はSE権限があっても編集できない"
);

assert(
  supportChatOperatorAllowed({
    operator: true,
    status: "active",
    accessMode: "standard",
    admin: false,
  }),
  "SE権限のある通常端末は対応可否と対応状況を操作できる"
);

assert(
  !supportChatOperatorAllowed({
    operator: false,
    status: "active",
    accessMode: "standard",
    admin: true,
  }),
  "管理者でもSE権限がなければ対応可否と対応状況は操作できない"
);

assert(
  supportChatOperatorAllowed({
    operator: true,
    status: "active",
    accessMode: "standard",
    admin: true,
  }),
  "同じ端末が管理者とSEの両方を持てる"
);

assert(
  !supportChatOperatorAllowed({
    operator: true,
    status: "active",
    accessMode: "schedule_display",
    admin: true,
  }),
  "閲覧専用端末はSE権限があっても対応操作できない"
);

if (failed > 0) {
  console.error(`failed ${failed}`);
  process.exit(1);
}
console.log("verify-smartpass-manual-auth: ok");
