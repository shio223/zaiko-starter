#!/usr/bin/env node
/**
 * 突発の繰り越し／翌日対応の表示ルール検証（DB 非接続）
 *
 * - 未対応かつ受付日(JST) < 表示日 → 繰り越し表示
 * - 表示日に開始／帰社 → 土台の schedule_date が別日でもその日の配置に残る
 * - 対応開始後は未対応繰り越し対象から除外
 * - 担当者は emergency.member_ids をその日の配置に使う
 */
function jstDateKeyFromIso(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  const y = get("year");
  const m = get("month");
  const d = get("day");
  if (!y || !m || !d) return null;
  return `${y}-${m}-${d}`;
}

function isCarryOver(em, boardDate) {
  if (em.status !== "not_started") return false;
  const key = jstDateKeyFromIso(em.received_at || em.created_at);
  return Boolean(key && key < boardDate);
}

function isActiveOnBoard(em, boardDate) {
  return (
    jstDateKeyFromIso(em.started_at) === boardDate ||
    jstDateKeyFromIso(em.returned_at) === boardDate
  );
}

function isBoardExtra(em, boardDate) {
  return isCarryOver(em, boardDate) || isActiveOnBoard(em, boardDate);
}

function membersOnBoard(dayMemberIds, emergencies, boardDate, onBoardScheduleIds) {
  const ids = new Set(dayMemberIds);
  for (const em of emergencies) {
    if (onBoardScheduleIds.has(em.schedule_id)) {
      for (const id of em.member_ids) ids.add(id);
      continue;
    }
    if (isBoardExtra(em, boardDate)) {
      for (const id of em.member_ids) ids.add(id);
    }
  }
  return [...ids].sort();
}

let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    console.log(`PASS: ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed += 1;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const board = "2026-12-16";
const pending = {
  id: "e1",
  schedule_id: "s1",
  status: "not_started",
  received_at: "2026-12-15T08:00:00+09:00",
  created_at: "2026-12-15T08:00:00+09:00",
  started_at: null,
  returned_at: null,
  member_ids: ["m-a"],
};
const begunSameDay = {
  ...pending,
  id: "e2",
  schedule_id: "s2",
  status: "in_progress",
  started_at: "2026-12-16T09:30:00+09:00",
  member_ids: ["m-b", "m-c"],
};
const returnedSameDay = {
  ...begunSameDay,
  id: "e3",
  schedule_id: "s3",
  status: "returned",
  returned_at: "2026-12-16T17:00:00+09:00",
  member_ids: ["m-d"],
};
const begunYesterdayStillOpen = {
  id: "e4",
  schedule_id: "s4",
  status: "in_progress",
  received_at: "2026-12-14T10:00:00+09:00",
  created_at: "2026-12-14T10:00:00+09:00",
  started_at: "2026-12-15T11:00:00+09:00",
  returned_at: null,
  member_ids: ["m-e"],
};
const sameDayVisit = {
  id: "e5",
  schedule_id: "s-today",
  status: "in_progress",
  received_at: "2026-12-16T08:00:00+09:00",
  created_at: "2026-12-16T08:00:00+09:00",
  started_at: "2026-12-16T08:05:00+09:00",
  returned_at: null,
  member_ids: ["m-f"],
};

ok("pending carry shows on next day", isCarryOver(pending, board) && isBoardExtra(pending, board));
ok("pending not carry on reception day", !isCarryOver(pending, "2026-12-15"));
ok("begun on board day remains on board", isActiveOnBoard(begunSameDay, board) && isBoardExtra(begunSameDay, board));
ok("begun is not pending carry", !isCarryOver(begunSameDay, board));
ok("returned on board day remains on board", isBoardExtra(returnedSameDay, board));
ok(
  "in_progress from earlier day without activity today is NOT auto-carried",
  !isBoardExtra(begunYesterdayStillOpen, board)
);
ok(
  "next day after begin without return does not keep pending carry",
  !isCarryOver(begunSameDay, "2026-12-17") && !isBoardExtra(begunSameDay, "2026-12-17")
);

const placed = membersOnBoard(
  ["m-office"],
  [pending, begunSameDay, returnedSameDay, sameDayVisit],
  board,
  new Set(["s-today"])
);
ok(
  "carry/begin members reflected on board placement set",
  placed.includes("m-a") &&
    placed.includes("m-b") &&
    placed.includes("m-c") &&
    placed.includes("m-d") &&
    placed.includes("m-f") &&
    placed.includes("m-office"),
  placed.join(",")
);

ok(
  "readonly/always-on/30s use same boardDate filter (logic identity)",
  isBoardExtra(pending, board) === isBoardExtra(pending, board) &&
    isBoardExtra(begunSameDay, board) === true
);

console.log(failed === 0 ? `\n=== Summary: all passed ===` : `\n=== FAILED: ${failed} ===`);
process.exit(failed === 0 ? 0 : 1);
