/**
 * 036 適用前の読取専用 JSON バックアップ（書き込みなし）
 *
 * 対象:
 *   - schedule_emergencies
 *   - schedule_emergency_assignments
 *   - schedules（全件：standalone 取消で土台削除し得るため）
 *   - schedule_assignments（schedules 削除時 CASCADE）
 *
 *   node scripts/backup-schedule-emergencies-json.mjs
 */
import { mkdirSync, writeFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

function loadEnvLocal() {
  const path = join(process.cwd(), ".env.local");
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const i = t.indexOf("=");
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

async function fetchAll(base, key, table) {
  const rows = [];
  const page = 1000;
  let from = 0;
  for (;;) {
    const url = `${base}/rest/v1/${table}?select=*&order=id.asc&limit=${page}&offset=${from}`;
    const res = await fetch(url, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      throw new Error(`${table} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch)) throw new Error(`${table}: unexpected body`);
    rows.push(...batch);
    if (batch.length < page) break;
    from += page;
  }
  return rows;
}

async function main() {
  const env = { ...loadEnvLocal(), ...process.env };
  const base = (env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!base || !key) {
    console.error("FAIL: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY required");
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = join(homedir(), "Documents", "zaiko-starter-backups", `${stamp}-036-json`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // ignore
  }

  const tables = [
    "schedule_emergencies",
    "schedule_emergency_assignments",
    "schedules",
    "schedule_assignments",
  ];
  const counts = {
    backed_up_at: new Date().toISOString(),
    note: "read-only REST export; no writes performed",
    tables: {},
  };

  for (const table of tables) {
    const rows = await fetchAll(base, key, table);
    writeFileSync(join(dir, `${table}.json`), JSON.stringify(rows, null, 2));
    counts.tables[table] = rows.length;
  }

  writeFileSync(join(dir, "counts.json"), JSON.stringify(counts, null, 2));
  writeFileSync(
    join(dir, "RESTORE.md"),
    [
      "# 036 JSON バックアップからの復元（概要）",
      "",
      "読取専用エクスポート。本番への無断書き込み禁止。",
      "",
      "```json",
      JSON.stringify(counts, null, 2),
      "```",
      "",
      "## 復元順（承認後・検証DB推奨）",
      "",
      "1. `schedules.json`",
      "2. `schedule_assignments.json`",
      "3. `schedule_emergencies.json`",
      "4. `schedule_emergency_assignments.json`",
      "",
      "FK（member_id / schedule_id）が先に存在していること。",
      "可能なら pg_dump custom の方が確実。",
      "",
    ].join("\n")
  );

  console.log(JSON.stringify({ event: "backup_ok", dir, ...counts }, null, 2));
}

main().catch((err) => {
  console.error("FAIL:", err.message);
  process.exit(1);
});
