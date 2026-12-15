#!/usr/bin/env node
/**
 * 036 状態モデルのロジック検証（DB 非依存・書き込みなし）
 * origin と status を混同しないこと、unbegin 後に対応中へ戻らないことを確認する。
 *
 * 実行: node scripts/verify-036-status-model.mjs
 */

function deriveStatus({ status, returned_at, origin }) {
  // アプリ側: status があれば正。無ければ returned_at のみ（origin は見ない）
  if (status === "not_started" || status === "in_progress" || status === "returned") {
    return status;
  }
  void origin;
  return returned_at ? "returned" : "in_progress";
}

function simulateUnbegin(row) {
  if (row.status === "returned") throw new Error("unbegin after returned");
  return { ...row, status: "not_started", started_at: null };
}

function simulateBegin(row) {
  if (row.status === "returned") throw new Error("begin after returned");
  return {
    ...row,
    status: "in_progress",
    started_at: row.started_at ?? "2026-12-15T00:00:00Z",
  };
}

function simulateReturn(row) {
  if (row.status === "not_started") throw new Error("return before begin");
  return {
    ...row,
    status: "returned",
    returned_at: row.returned_at ?? "2026-12-15T01:00:00Z",
  };
}

function simulateUnreturn(row) {
  return { ...row, status: "in_progress", returned_at: null };
}

const cases = [];

function assert(name, cond) {
  cases.push({ name, ok: Boolean(cond) });
  if (!cond) console.error("FAIL:", name);
}

// 既存オープン（036 backfill）: origin=unknown, started_at=null, status=in_progress
{
  const legacyOpen = {
    origin: "unknown",
    started_at: null,
    returned_at: null,
    status: "in_progress",
  };
  assert("legacy open is in_progress via status", deriveStatus(legacyOpen) === "in_progress");
  assert(
    "legacy open is NOT decided by origin alone",
    !(legacyOpen.origin === "unknown" && legacyOpen.started_at === null && deriveStatus({
      origin: legacyOpen.origin,
      started_at: legacyOpen.started_at,
      returned_at: null,
      status: "not_started",
    }) === "in_progress")
  );
}

// unbegin 後は未対応（origin が unknown のままでも）
{
  let row = {
    origin: "unknown",
    started_at: "2026-12-15T00:00:00Z",
    returned_at: null,
    status: "in_progress",
  };
  row = simulateUnbegin(row);
  assert("after unbegin status=not_started", row.status === "not_started");
  assert("after unbegin started_at null", row.started_at === null);
  assert("after unbegin display=未対応", deriveStatus(row) === "not_started");
  assert("after unbegin origin unchanged", row.origin === "unknown");
}

// standalone 新規は未対応 → begin → 対応中 → 帰社
{
  let row = {
    origin: "standalone",
    started_at: null,
    returned_at: null,
    status: "not_started",
  };
  assert("standalone create = not_started", deriveStatus(row) === "not_started");
  let threw = false;
  try {
    simulateReturn(row);
  } catch {
    threw = true;
  }
  assert("cannot return from not_started", threw);
  row = simulateBegin(row);
  assert("after begin = in_progress", deriveStatus(row) === "in_progress");
  row = simulateReturn(row);
  assert("after return = returned", deriveStatus(row) === "returned");
  row = simulateUnreturn(row);
  assert("after unreturn = in_progress", deriveStatus(row) === "in_progress");
}

// from_schedule start（旧互換）は in_progress、started_at は任意
{
  const row = {
    origin: "from_schedule",
    started_at: null,
    returned_at: null,
    status: "in_progress",
  };
  assert("from_schedule start without started_at is still in_progress", deriveStatus(row) === "in_progress");
  assert("return allowed without started_at when in_progress", simulateReturn(row).status === "returned");
}

// 既存帰社済 backfill
{
  const row = {
    origin: "unknown",
    started_at: null,
    returned_at: "2026-12-11T08:26:25Z",
    status: "returned",
  };
  assert("legacy returned keeps null started_at", row.started_at === null);
  assert("legacy returned status", deriveStatus(row) === "returned");
}

const failed = cases.filter((c) => !c.ok);
console.log(`036 status model checks: ${cases.length - failed.length}/${cases.length} passed`);
if (failed.length) {
  process.exit(1);
}
