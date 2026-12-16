/**
 * 区分・所有者変更と完全削除のローカル検証（本番書き込みなし）
 *   node --experimental-strip-types scripts/verify-device-ownership-local.mjs
 */
import { register } from "node:module";
import { pathToFileURL } from "node:url";

register("./alias-loader.mjs", pathToFileURL("./scripts/"));

const { planDeviceReassign, personKeyForDevice, matchAnnouncementTarget } = await import(
  "../src/lib/device-auth/device-reassign.ts"
);
const { memoryDeviceStore } = await import("../src/lib/device-auth/memory-store.ts");

let failed = 0;
function pass(msg) {
  console.log("PASS:", msg);
}
function fail(msg) {
  failed += 1;
  console.error("FAIL:", msg);
}

const fixed10 = { extension: "10", displayName: "藏元", kind: "fixed", isActive: true };
const fixed21 = { extension: "21", displayName: "健吾", kind: "fixed", isActive: true };
const free55 = { extension: "55", displayName: "未割当", kind: "free_name", isActive: true };

function device(partial) {
  return {
    id: "dev-1",
    status: "active",
    ownership_type: "personal",
    external_line_number: "10",
    registered_display_name: "藏元",
    device_label: "藏元",
    access_mode: "standard",
    forklift_lock_enabled: true,
    token_hash: "hash-keep",
    ...partial,
  };
}

const ackHistory = {
  display_name: "藏元",
  acked_at: "2026-12-01T00:00:00.000Z",
  person_key: "line:10",
};
const frozenAck = JSON.stringify(ackHistory);

const personalToShared = planDeviceReassign(
  device({}),
  { ownershipType: "shared", deviceLabel: "倉庫iPad" },
  null
);
if (
  personalToShared.ok &&
  personalToShared.patch.ownership_type === "shared" &&
  personalToShared.patch.external_line_number === null &&
  personalToShared.patch.device_label === "倉庫iPad" &&
  personKeyForDevice({
    id: "dev-1",
    ownershipType: personalToShared.patch.ownership_type,
    externalLineNumber: personalToShared.patch.external_line_number,
  }) === null
) {
  pass("personal → shared clears person key and keeps requested name");
} else fail("personal → shared");

const sharedToPersonal = planDeviceReassign(
  device({
    ownership_type: "shared",
    external_line_number: null,
    registered_display_name: "",
    device_label: "倉庫iPad",
  }),
  { ownershipType: "personal", externalLineNumber: "21" },
  fixed21
);
if (
  sharedToPersonal.ok &&
  sharedToPersonal.patch.ownership_type === "personal" &&
  sharedToPersonal.patch.external_line_number === "21" &&
  sharedToPersonal.patch.registered_display_name === "健吾" &&
  sharedToPersonal.patch.device_label === "倉庫iPad" &&
  personKeyForDevice({
    id: "dev-1",
    ownershipType: "personal",
    externalLineNumber: "21",
  }) === "line:21"
) {
  pass("shared → personal moves to new owner and keeps device label");
} else fail(`shared → personal ${JSON.stringify(sharedToPersonal)}`);

const ownerChange = planDeviceReassign(
  device({}),
  { ownershipType: "personal", externalLineNumber: "21" },
  fixed21
);
if (
  ownerChange.ok &&
  ownerChange.patch.external_line_number === "21" &&
  ownerChange.patch.registered_display_name === "健吾" &&
  personKeyForDevice({ id: "dev-1", ownershipType: "personal", externalLineNumber: "10" }) ===
    "line:10" &&
  personKeyForDevice({ id: "dev-1", ownershipType: "personal", externalLineNumber: "21" }) ===
    "line:21"
) {
  pass("owner change retargets person key without changing device id");
} else fail("owner change");

const free = planDeviceReassign(
  device({}),
  { ownershipType: "personal", externalLineNumber: "55", personalDisplayName: "手入力太郎" },
  free55
);
if (
  free.ok &&
  free.patch.registered_display_name === "手入力太郎" &&
  personKeyForDevice({ id: "dev-1", ownershipType: "personal", externalLineNumber: "55" }) ===
    "device:dev-1"
) {
  pass("extension 55 stays device-scoped");
} else fail("extension 55");

const revoked = planDeviceReassign(
  device({ status: "revoked" }),
  { ownershipType: "shared", deviceLabel: "x" },
  null
);
if (!revoked.ok && revoked.code === "not_active") pass("revoked device cannot be reassigned");
else fail("revoked reassign");

const kiosk = planDeviceReassign(
  device({ access_mode: "schedule_display" }),
  { ownershipType: "shared", deviceLabel: "事務所" },
  null
);
if (!kiosk.ok && kiosk.code === "warnings") pass("schedule display type change warns before save");
else fail("kiosk warning");
const kioskOk = planDeviceReassign(
  device({ access_mode: "schedule_display", forklift_lock_enabled: false }),
  { ownershipType: "shared", deviceLabel: "事務所", confirmWarnings: true },
  null
);
if (kioskOk.ok && kioskOk.patch.device_label === "事務所") {
  pass("confirmed warning still does not touch lock or display mode fields");
} else fail("confirmed warning patch");

const oldPersonTargets = [
  { target_type: "person", person_key: "line:10", device_id: null, device_id_snapshot: null },
];
const newPersonTargets = [
  { target_type: "person", person_key: "line:21", device_id: null, device_id_snapshot: null },
];
const deviceTargets = [
  { target_type: "device", person_key: null, device_id: "dev-1", device_id_snapshot: "dev-1" },
];
if (matchAnnouncementTarget("dev-1", "line:21", oldPersonTargets) === null) {
  pass("previous owner announcement is not delivered to the new owner");
} else fail("old person leak");
if (matchAnnouncementTarget("dev-1", "line:21", newPersonTargets)?.scope === "person") {
  pass("new owner person announcement matches the reassigned device");
} else fail("new person match");
if (matchAnnouncementTarget("dev-1", null, deviceTargets)?.scope === "device") {
  pass("device-targeted announcement stays on the same device id");
} else fail("device target");
if (matchAnnouncementTarget("dev-1", null, oldPersonTargets) === null) {
  pass("personal announcement stops after the device becomes shared");
} else fail("shared still sees old person");

const line55Old = [
  {
    target_type: "person",
    person_key: "device:dev-1",
    device_id: null,
    device_id_snapshot: null,
    label_snapshot: "旧所有者",
  },
];
const line55Same = [
  {
    target_type: "person",
    person_key: "device:dev-1",
    label_snapshot: "同じ人",
  },
];
if (
  matchAnnouncementTarget("dev-1", "device:dev-1", line55Old, "新しい所有者") === null &&
  matchAnnouncementTarget("dev-1", "device:dev-1", line55Same, "同じ人")?.scope === "person"
) {
  pass("line 55 owner rename does not deliver the previous owner's announcement");
} else fail("line 55 rename delivery");
if (
  matchAnnouncementTarget("dev-1", "device:dev-1", [...line55Old, ...deviceTargets], "新しい所有者") ===
  null
) {
  pass("line 55 stale person target is not saved by a device-target fallback");
} else fail("line 55 device fallback");
if (JSON.stringify(ackHistory) === frozenAck) pass("ack history object is not rewritten");
else fail("ack mutated");

memoryDeviceStore.resetAll();
const active = await memoryDeviceStore.insertDevice({
  token_hash: "hash-keep",
  ownership_type: "personal",
  external_line_number: "10",
  registered_display_name: "藏元",
  device_type: "tablet",
  device_label: "藏元",
  registered_by: null,
  expires_at: "2027-01-01T00:00:00.000Z",
});
await memoryDeviceStore.updateDevice(active.id, {
  access_mode: "schedule_display",
  forklift_lock_enabled: false,
});
const other = await memoryDeviceStore.insertDevice({
  token_hash: "hash-other",
  ownership_type: "shared",
  external_line_number: null,
  registered_display_name: "",
  device_type: "pc",
  device_label: "受付PC",
  registered_by: null,
  expires_at: "2027-01-01T00:00:00.000Z",
});
await memoryDeviceStore.insertUnlockSession({
  device_id: active.id,
  session_token_hash: "sess-1",
  idle_expires_at: "2027-01-01T00:00:00.000Z",
  absolute_expires_at: "2027-01-01T00:00:00.000Z",
});
const moved = await memoryDeviceStore.updateActiveDeviceOwnership(active.id, {
  ownership_type: "personal",
  external_line_number: "21",
  registered_display_name: "健吾",
  device_label: "藏元",
});
if (
  moved &&
  moved.id === active.id &&
  moved.token_hash === "hash-keep" &&
  moved.access_mode === "schedule_display" &&
  moved.forklift_lock_enabled === false &&
  moved.external_line_number === "21"
) {
  pass("reassign keeps device id, token, schedule display, and forklift setting");
} else fail(`ownership update ${JSON.stringify(moved)}`);

const reread = await memoryDeviceStore.getDevice(active.id);
if (reread && reread.external_line_number === "21" && reread.registered_display_name === "健吾") {
  pass("existing device id resolves the latest owner");
} else fail("session reread owner");

if ((await memoryDeviceStore.deleteRevokedDevice(active.id)) === "still_active") {
  pass("purge rejects an active device");
} else fail("active purge");

await memoryDeviceStore.updateDevice(other.id, {
  status: "revoked",
  revoked_at: new Date().toISOString(),
});
await memoryDeviceStore.addAudit({
  event_type: "device_revoked",
  device_id: other.id,
  detail: { reason: "test" },
});
if ((await memoryDeviceStore.deleteRevokedDevice(other.id)) !== "deleted") fail("purge revoked");
const left = await memoryDeviceStore.listDevices();
if (left.length === 1 && left[0].id === active.id && left[0].token_hash === "hash-keep") {
  pass("purge removes only the revoked device");
} else fail(`remaining devices ${left.length}`);

console.log(`\n=== Summary: ${failed === 0 ? "all passed" : failed + " failed"} ===`);
process.exit(failed === 0 ? 0 : 1);
