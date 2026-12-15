/**
 * 閲覧専用端末の読み取り許可パス契約テスト（ソース静的確認）
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const root = resolve(import.meta.dirname, "..");
const sd = readFileSync(resolve(root, "src/lib/device-auth/schedule-display.ts"), "utf8");
const auth = readFileSync(resolve(root, "src/lib/auth/api-auth.ts"), "utf8");
const gate = readFileSync(resolve(root, "src/components/auth/AppAuthGate.tsx"), "utf8");
const shell = readFileSync(resolve(root, "src/components/schedule/ScheduleShell.tsx"), "utf8");

assert(sd.includes('"/api/bff/schedules"'), "schedules GET allow");
assert(sd.includes("method.toUpperCase() !== \"GET\""), "non-GET denied");
assert(auth.includes("isScheduleDisplayReadAllowed"), "api-auth enforces allowlist");
assert(auth.includes("MSG.forbidden"), "forbidden on write");
assert(gate.includes('pathname === "/schedule"') && gate.includes('pathname === "/schedule/month"'), "only schedule paths");
assert(shell.includes("閲覧専用"), "locked shell badge");
assert(shell.includes("今日の配置") && shell.includes("月間予定"), "tab switch");
assert(!shell.includes("紙スキャン") || shell.includes("LockedDisplayShell"), "scan not in locked-only path check");

assert(shell.includes("function LockedDisplayShell"), "LockedDisplayShell exists");
assert(gate.includes('router.replace("/schedule?display=always")'), "redirect non-schedule");

console.log("PASS schedule-display auth contracts");
