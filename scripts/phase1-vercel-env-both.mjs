/**
 * 正式本番（zaiko-starter）Production に必要な env を投入（再デプロイなし）
 *
 *   node scripts/phase1-vercel-env-both.mjs
 *
 * 2026-12: 本番URL単一化により対象は zaiko-starter のみ。
 * zaiko-starter-blau は Git 切断済み・公開停止は実機確認後。
 * 詳細: docs/production-single-url.md
 *
 * 認証: Vercel CLI ログイン、または VERCEL_TOKEN /
 *   ~/Documents/zaiko-starter-backups/phase1-work/vercel-token
 *
 * 値: phase1-work/vercel-env-values.env または .env.local
 * 秘密は標準出力に出さない。既存の他キーは削除しない。
 */
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";

const WORK = join(homedir(), "Documents/zaiko-starter-backups/phase1-work");
const PROJECTS = ["zaiko-starter"];
const KEYS = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "DEVICE_AUTH_PEPPER",
  "FORKLIFT_TARGET_X",
  "FORKLIFT_TARGET_Y",
  "FORKLIFT_TARGET_RX",
  "FORKLIFT_TARGET_RY",
];
const FORBIDDEN = [
  "DEVICE_AUTH_DISABLE_LEGACY_BYPASS",
  "DEVICE_AUTH_DEV_STORE",
  "DEVICE_AUTH_DEV_ADMIN_EMAIL",
  "DEVICE_AUTH_DEV_ADMIN_PASSWORD",
];

function log(event, detail = {}) {
  console.log(JSON.stringify({ event, ...detail }));
}

function loadEnvFile(path) {
  const map = {};
  if (!existsSync(path)) return map;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    let v = t.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    map[t.slice(0, i).trim()] = v;
  }
  return map;
}

function loadValues() {
  const fromWork = loadEnvFile(join(WORK, "vercel-env-values.env"));
  const fromLocal = loadEnvFile(resolve(process.cwd(), ".env.local"));
  const out = {};
  for (const k of KEYS) {
    out[k] = fromWork[k] || fromLocal[k] || "";
    if (!out[k]) throw new Error(`missing value for ${k}`);
  }
  if (out.DEVICE_AUTH_PEPPER.length < 32) {
    throw new Error("DEVICE_AUTH_PEPPER too short");
  }
  return out;
}

function resolveToken() {
  if (process.env.VERCEL_TOKEN) return process.env.VERCEL_TOKEN.trim();
  const p = join(WORK, "vercel-token");
  if (existsSync(p)) return readFileSync(p, "utf8").trim().split(/\r?\n/)[0];
  return null;
}

function vercel(args, { token, input } = {}) {
  const env = { ...process.env };
  if (token) env.VERCEL_TOKEN = token;
  return spawnSync("npx", ["--yes", "vercel", ...args], {
    encoding: "utf8",
    env,
    input,
    maxBuffer: 5 * 1024 * 1024,
  });
}

function cliLoggedIn(token) {
  const who = vercel(["whoami"], { token });
  const text = `${who.stdout || ""}${who.stderr || ""}`;
  if (who.status !== 0) return false;
  if (/Logged out|Error|not logged/i.test(text)) return false;
  return Boolean((who.stdout || "").trim());
}

function upsertViaCli(token, project, key, value) {
  const res = vercel(
    [
      "env",
      "add",
      key,
      "--environment",
      "production",
      "--project",
      project,
      "--value",
      value,
      "--force",
      "--yes",
      "--sensitive",
    ],
    { token }
  );
  const text = `${res.stdout || ""}${res.stderr || ""}`;
  const ok =
    res.status === 0 ||
    /Saved|Added|Updated|Overwrote|already exists/i.test(text);
  return {
    key,
    ok,
    status: res.status,
    // do not include stdout (may echo)
    hint: ok ? "upserted" : "failed",
  };
}

function listProductionKeysViaCli(token, project) {
  const res = vercel(
    ["env", "ls", "--environment", "production", "--project", project, "--json"],
    { token }
  );
  // older CLI may not support --json / --environment on ls
  if (res.status !== 0) {
    const res2 = vercel(["env", "ls", project, "--json"], { token });
    if (res2.status !== 0) {
      // fallback plain
      const res3 = vercel(["env", "ls", "--project", project], { token });
      const text = `${res3.stdout || ""}\n${res3.stderr || ""}`;
      const keys = [];
      for (const line of text.split(/\n/)) {
        const m = line.match(/^([A-Z0-9_]+)\s+/);
        if (m && /Production/i.test(line)) keys.push(m[1]);
      }
      return { keys, raw_ok: res3.status === 0 };
    }
    try {
      const data = JSON.parse(res2.stdout || "[]");
      const arr = Array.isArray(data) ? data : data.envs || [];
      const keys = arr
        .filter((e) => {
          const t = e.target || e.targets || [];
          return Array.isArray(t) ? t.includes("production") : t === "production";
        })
        .map((e) => e.key);
      return { keys, raw_ok: true };
    } catch {
      return { keys: [], raw_ok: false };
    }
  }
  try {
    const data = JSON.parse(res.stdout || "[]");
    const arr = Array.isArray(data) ? data : data.envs || [];
    const keys = arr.map((e) => e.key);
    return { keys, raw_ok: true };
  } catch {
    return { keys: [], raw_ok: false };
  }
}

function api(token, path, { method = "GET", body } = {}) {
  const res = spawnSync(
    "curl",
    [
      "-sS",
      "-X",
      method,
      "-H",
      `Authorization: Bearer ${token}`,
      "-H",
      "Content-Type: application/json",
      ...(body ? ["-d", body] : []),
      `https://api.vercel.com${path}`,
    ],
    { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }
  );
  if (res.status !== 0) throw new Error(`curl failed: ${res.status}`);
  return JSON.parse(res.stdout || "{}");
}

function upsertViaApi(token, projectId, teamId, key, value) {
  const q = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
  const listed = api(token, `/v9/projects/${projectId}/env${q}`);
  const envs = listed.envs || [];
  const productionOnes = envs.filter((e) => {
    if (e.key !== key) return false;
    const t = e.target || [];
    return Array.isArray(t) ? t.includes("production") : t === "production";
  });
  for (const e of productionOnes) {
    api(token, `/v9/projects/${projectId}/env/${e.id}${q}`, { method: "DELETE" });
  }
  const created = api(token, `/v10/projects/${projectId}/env${q}`, {
    method: "POST",
    body: JSON.stringify({
      key,
      value,
      type: "encrypted",
      target: ["production"],
    }),
  });
  if (created.error) {
    throw new Error(`${key}: ${created.error.message || "create failed"}`);
  }
  return { key, action: productionOnes.length ? "updated" : "created", ok: true };
}

async function main() {
  const values = loadValues();
  const token = resolveToken();
  const loggedIn = cliLoggedIn(token || undefined);

  if (!loggedIn && !token) {
    mkdirSync(WORK, { recursive: true });
    writeFileSync(
      join(WORK, "vercel-token-needed.txt"),
      [
        "Cursor 実行環境の Vercel CLI は未ログインです。",
        "次のいずれかで再実行してください:",
        "",
        "A) ログイン済みのターミナルで:",
        "   cd \"/Users/shiota/Desktop/Access＿zaiko\"",
        "   node scripts/phase1-vercel-env-both.mjs",
        "",
        "B) https://vercel.com/account/tokens で token 作成 →",
        "   ~/Documents/zaiko-starter-backups/phase1-work/vercel-token に1行保存",
        "   chmod 600 そのファイル → 上記 node を再実行（またはエージェントに再依頼）",
        "",
      ].join("\n")
    );
    log("auth_required", { path: join(WORK, "vercel-token-needed.txt") });
    process.exitCode = 2;
    return;
  }

  const report = [];

  if (token && !loggedIn) {
    // API path for dual projects
    const teams = api(token, "/v2/teams");
    const teamList = teams.teams || [];
    const scopes = [
      { teamId: null, label: "personal" },
      ...teamList.map((t) => ({ teamId: t.id, label: t.slug || t.id })),
    ];
    for (const name of PROJECTS) {
      let hit = null;
      for (const s of scopes) {
        const q = new URLSearchParams({ search: name, limit: "20" });
        if (s.teamId) q.set("teamId", s.teamId);
        const data = api(token, `/v9/projects?${q}`);
        const exact = (data.projects || []).find((p) => p.name === name);
        if (exact) {
          hit = { name, id: exact.id, teamId: s.teamId, scope: s.label };
          break;
        }
      }
      if (!hit) throw new Error(`project not found: ${name}`);
      const actions = [];
      for (const key of KEYS) {
        actions.push(upsertViaApi(token, hit.id, hit.teamId, key, values[key]));
      }
      const listed = api(
        token,
        `/v9/projects/${hit.id}/env${hit.teamId ? `?teamId=${hit.teamId}` : ""}`
      );
      const prodKeys = new Set(
        (listed.envs || [])
          .filter((e) => {
            const t = e.target || [];
            return Array.isArray(t) ? t.includes("production") : t === "production";
          })
          .map((e) => e.key)
      );
      report.push({
        project: name,
        mode: "api",
        actions: actions.map((a) => ({ key: a.key, action: a.action })),
        verify: {
          required_present: KEYS.every((k) => prodKeys.has(k)),
          required: KEYS.map((k) => ({ key: k, in_production: prodKeys.has(k) })),
          forbidden_in_production: FORBIDDEN.filter((k) => prodKeys.has(k)),
          production_key_count: prodKeys.size,
        },
      });
    }
  } else {
    // CLI path
    for (const project of PROJECTS) {
      const actions = [];
      for (const key of KEYS) {
        actions.push(upsertViaCli(token || undefined, project, key, values[key]));
      }
      const failed = actions.filter((a) => !a.ok);
      if (failed.length) {
        throw new Error(
          `${project}: failed keys ${failed.map((f) => f.key).join(",")}`
        );
      }
      const { keys, raw_ok } = listProductionKeysViaCli(token || undefined, project);
      const set = new Set(keys);
      report.push({
        project,
        mode: "cli",
        actions: actions.map((a) => ({ key: a.key, hint: a.hint })),
        verify: {
          list_ok: raw_ok,
          required_present: KEYS.every((k) => set.has(k)),
          required: KEYS.map((k) => ({
            key: k,
            in_production: set.has(k),
          })),
          forbidden_in_production: FORBIDDEN.filter((k) => set.has(k)),
          production_key_count: set.size,
        },
      });
    }
  }

  for (const r of report) {
    if (!r.verify.required_present) {
      throw new Error(`${r.project}: required Production keys missing after apply`);
    }
  }

  mkdirSync(WORK, { recursive: true });
  const summaryPath = join(WORK, "vercel-env-apply-summary.json");
  writeFileSync(
    summaryPath,
    JSON.stringify({ at: new Date().toISOString(), report }, null, 2)
  );
  chmodSync(summaryPath, 0o600);
  log("done", {
    summary: summaryPath,
    projects: report.map((r) => ({
      project: r.project,
      mode: r.mode,
      required_present: r.verify.required_present,
      forbidden_in_production: r.verify.forbidden_in_production,
      production_key_count: r.verify.production_key_count,
      keys: r.verify.required,
    })),
  });
}

main().catch((e) => {
  console.error(
    JSON.stringify({
      event: "fatal",
      message: e instanceof Error ? e.message : String(e),
    })
  );
  process.exit(1);
});
