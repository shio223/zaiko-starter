/**
 * 038 適用前の読取専用 JSON バックアップ（本番書き込みなし）
 *
 * 対象（お知らせ追加前の関連・業務コア）:
 *   registered_devices, device_extension_directory,
 *   schedule_emergencies, schedule_emergency_assignments,
 *   schedules, schedule_assignments, schedule_members,
 *   products, shelves（件数＋サンプルは全件）
 *
 *   node scripts/backup-038-pre-json.mjs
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

async function fetchAll(base, key, table, orderCol = "id") {
  const rows = [];
  const page = 1000;
  let from = 0;
  for (;;) {
    const order = orderCol ? `&order=${orderCol}.asc` : "";
    const url = `${base}/rest/v1/${table}?select=*${order}&limit=${page}&offset=${from}`;
    const res = await fetch(url, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      const text = (await res.text()).slice(0, 400);
      // テーブル未存在はスキップ（038未適用の確認にもなる）
      if (
        res.status === 404 ||
        /Could not find the table|schema cache|does not exist/i.test(text)
      ) {
        // id 列が無い場合は order なしで再試行
        if (/column .* does not exist/i.test(text) && orderCol) {
          return fetchAll(base, key, table, "");
        }
        return { missing: true, rows: [], status: res.status, text };
      }
      throw new Error(`${table} HTTP ${res.status}: ${text}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch)) throw new Error(`${table}: unexpected body`);
    rows.push(...batch);
    if (batch.length < page) break;
    from += page;
  }
  return { missing: false, rows };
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
  const dir = join(homedir(), "Documents", "zaiko-starter-backups", `${stamp}-038-pre-json`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // ignore
  }

  const tables = [
    "registered_devices",
    "device_extension_directory",
    "device_audit_logs",
    "schedule_emergencies",
    "schedule_emergency_assignments",
    "schedules",
    "schedule_assignments",
    "schedule_members",
    "products",
    "shelves",
    // 038 未適用なら missing になる想定
    "app_announcements",
    "app_announcement_targets",
    "app_announcement_acks",
  ];

  const manifest = {
    createdAt: new Date().toISOString(),
    purpose: "038 announcements migration pre-apply backup (read-only JSON)",
    supabaseUrl: base,
    tables: {},
  };

  for (const table of tables) {
    process.stdout.write(`backup ${table}... `);
    const result = await fetchAll(base, key, table);
    const outPath = join(dir, `${table}.json`);
    writeFileSync(outPath, JSON.stringify(result.rows, null, 2), { mode: 0o600 });
    manifest.tables[table] = {
      missing: result.missing,
      count: result.rows.length,
      file: `${table}.json`,
      note: result.missing ? result.text?.slice(0, 120) : undefined,
    };
    console.log(result.missing ? "MISSING" : `${result.rows.length} rows`);
  }

  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), {
    mode: 0o600,
  });
  console.log("\nOK backup dir:", dir);
  console.log(JSON.stringify(manifest.tables, null, 2));
}

main().catch((e) => {
  console.error("FAIL", e);
  process.exit(1);
});
