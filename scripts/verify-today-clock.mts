/**
 * 今日の配置の時計が日本時間の HH:mm になることを確認する。
 *
 *   node --experimental-strip-types --import ./scripts/smartpass-ts-loader.mjs \
 *     scripts/verify-today-clock.mts
 */
import { formatJstHm } from "../src/lib/utils/schedule-date.ts";

let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log("OK", message);
    return;
  }
  failed += 1;
  console.error("FAIL", message);
}

assert(formatJstHm(new Date("2026-12-22T09:34:56.000Z")) === "18:34", "UTC 09:34 は日本時間 18:34");
assert(formatJstHm(new Date("2026-12-22T15:00:00.000Z")) === "00:00", "日付が変わる直前の次は 00:00");
assert(formatJstHm(new Date("2026-12-22T14:59:59.000Z")) === "23:59", "23:59 は秒を出さない");
assert(/^\d{2}:\d{2}$/.test(formatJstHm(new Date())), "現在時刻は HH:mm");

if (failed > 0) {
  console.error(`failed ${failed}`);
  process.exit(1);
}
console.log("verify-today-clock: ok");
