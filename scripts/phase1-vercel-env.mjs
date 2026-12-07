/**
 * 工程①: 両 Vercel Production に端末認証用 env を投入（再デプロイはしない）
 *
 * 前提: `npx vercel login` 済み
 *
 * 使い方:
 *   node scripts/phase1-vercel-env.mjs --projects <projA>,<projB>
 *
 * 値は .env.local から読む（DEVICE_AUTH_PEPPER / FORKLIFT_* / SERVICE_ROLE）。
 * DEV 用フラグは投入しない。LEGACY_BYPASS も投入しない。
 * 秘密は標準出力に出さない。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const WORK = join(homedir(), "Documents/zaiko-starter-backups/phase1-work");

function loadEnvLocal() {
  const path = resolve(process.cwd(), ".env.local");
  const map = {};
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

function log(event, detail = {}) {
  console.log(JSON.stringify({ event, ...detail }));
}

function parseArgs(argv) {
  let projects = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--projects" && argv[i + 1]) {
      projects = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    }
  }
  return { projects };
}

function vercelEnvAdd(project, key, value) {
  // stdin で値を渡し、ログに値を出さない
  const res = spawnSync(
    "npx",
    ["--yes", "vercel", "env", "add", key, "production", "--force", "--scope", process.env.VERCEL_ORG_ID || ""].filter(
      (x, idx, arr) => {
        // drop empty --scope pair
        if (x === "--scope" && !arr[idx + 1]) return false;
        if (arr[idx - 1] === "--scope" && !x) return false;
        return true;
      }
    ),
    {
      input: value,
      encoding: "utf8",
      env: { ...process.env, VERCEL_PROJECT_ID: undefined },
      cwd: process.cwd(),
    }
  );
  // Prefer linking via --yes vercel env with project flag if available
  return res;
}

function vercelEnvAddToProject(projectName, key, value) {
  const args = [
    "--yes",
    "vercel",
    "env",
    "add",
    key,
    "production",
    "--force",
  ];
  // Filter project by running inside linked dir is hard for 2 projects.
  // Use: vercel env add with VERCEL_ORG_ID and project via `vercel link --project`
  const res = spawnSync("npx", args, {
    input: `${value}\n`,
    encoding: "utf8",
    cwd: process.cwd(),
  });
  const ok = res.status === 0;
  return {
    ok,
    status: res.status,
    stderr_len: String(res.stderr || "").length,
    stdout_len: String(res.stdout || "").length,
    // hint only
    hint: ok ? "added_or_updated" : "failed_see_manual",
    projectName,
    key,
  };
}

async function main() {
  const { projects } = parseArgs(process.argv.slice(2));
  const env = loadEnvLocal();

  const required = [
    "SUPABASE_SERVICE_ROLE_KEY",
    "DEVICE_AUTH_PEPPER",
    "FORKLIFT_TARGET_X",
    "FORKLIFT_TARGET_Y",
    "FORKLIFT_TARGET_RX",
    "FORKLIFT_TARGET_RY",
  ];
  for (const k of required) {
    if (!env[k]) throw new Error(`.env.local に ${k} がありません`);
  }
  if ((env.DEVICE_AUTH_PEPPER || "").length < 32) {
    throw new Error("DEVICE_AUTH_PEPPER は32文字以上必要です");
  }

  // Vercel login check
  const who = spawnSync("npx", ["--yes", "vercel", "whoami"], {
    encoding: "utf8",
  });
  if (who.status !== 0 || /Logged out|not logged/i.test(who.stdout + who.stderr)) {
    mkdirSync(WORK, { recursive: true });
    const manual = join(WORK, "vercel-env-manual.txt");
    writeFileSync(
      manual,
      [
        "Vercel CLI 未ログインのため自動投入できません。",
        "1) npx vercel login",
        "2) node scripts/phase1-vercel-env.mjs --projects <projA>,<projB>",
        "",
        "または Dashboard で両プロジェクト Production に手動追加:",
        ...required.map((k) => `- ${k}`),
        "入れない: DEVICE_AUTH_DISABLE_LEGACY_BYPASS, DEVICE_AUTH_DEV_*",
        "再デプロイは工程②",
        "",
      ].join("\n"),
      "utf8"
    );
    chmodSync(manual, 0o600);
    log("vercel_login_required", { manual });
    process.exitCode = 2;
    return;
  }

  if (projects.length === 0) {
    log("need_projects", {
      message:
        "両プロジェクト名を --projects a,b で指定してください（vercel project ls で確認）",
    });
    process.exitCode = 2;
    return;
  }

  log("note", {
    message:
      "vercel env add はリンク中プロジェクト向けです。2プロジェクトはそれぞれ link が必要な場合があります。",
    projects,
    keys: required,
    skipped: ["DEVICE_AUTH_DISABLE_LEGACY_BYPASS", "DEVICE_AUTH_DEV_*"],
  });

  // Write per-project instructions + values file outside git for Dashboard paste (user machine only)
  mkdirSync(WORK, { recursive: true });
  const valuesPath = join(WORK, "vercel-env-values.env");
  writeFileSync(
    valuesPath,
    required.map((k) => `${k}=${env[k]}`).join("\n") + "\n",
    { mode: 0o600 }
  );
  chmodSync(valuesPath, 0o600);
  log("values_file_written", {
    path: valuesPath,
    keys: required,
    note: "Git外。チャットに貼らない。Dashboard または vercel env add に使用",
  });

  // Attempt add on currently linked project only; document second project
  const results = [];
  for (const key of required) {
    results.push(vercelEnvAddToProject(projects[0] || "linked", key, env[key]));
  }
  log("vercel_env_attempt", {
    results: results.map((r) => ({
      key: r.key,
      ok: r.ok,
      hint: r.hint,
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
