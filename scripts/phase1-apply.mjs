/**
 * フェーズ6 工程①の自動適用（読取＋許可された書込のみ）
 *
 * 実行例:
 *   export SUPABASE_DB_URL='postgresql://…'   # ターミナルのみ。チャットに貼らない
 *   node scripts/phase1-apply.mjs
 *
 * または Git 外ファイル（推奨）:
 *   ~/Documents/zaiko-starter-backups/.supabase-db-url
 *   に接続 URI を1行で保存（chmod 600）
 *
 * オプション:
 *   --skip-sql          SQL を飛ばす
 *   --skip-storage      Storage を飛ばす
 *   --president-user-id <uuid>  社長専用の app_allowed_users.user_id に admin を付与
 *
 * しないこと: 020/028、commit/push、Vercel 再デプロイ、LEGACY_BYPASS、共用アカウントへの admin
 */
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";

const ROOT = process.cwd();
const BUCKET = "lock-assets";
const ASSETS = [
  "building.png",
  "forklift.png",
  "delivery-truck.svg",
  "kei-truck.svg",
  "pallets.svg",
];
const SHARED_NAME_RE = /管理者用|共用|共有|shared|common/i;
const PRESIDENT_NAME_RE = /社長/;

function loadEnvLocal() {
  const path = resolve(ROOT, ".env.local");
  if (!existsSync(path)) throw new Error(".env.local がありません");
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

function parseArgs(argv) {
  const out = {
    skipSql: false,
    skipStorage: false,
    presidentUserId: null,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--skip-sql") out.skipSql = true;
    else if (argv[i] === "--skip-storage") out.skipStorage = true;
    else if (argv[i] === "--president-user-id" && argv[i + 1]) {
      out.presidentUserId = argv[++i];
    }
  }
  return out;
}

function log(event, detail = {}) {
  console.log(JSON.stringify({ event, ...detail }));
}

function resolveDbUrl() {
  if (process.env.SUPABASE_DB_URL) return process.env.SUPABASE_DB_URL;
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = join(
    homedir(),
    "Documents/zaiko-starter-backups/.supabase-db-url"
  );
  if (existsSync(file)) {
    const v = readFileSync(file, "utf8").trim().split(/\r?\n/)[0]?.trim();
    if (v) return v;
  }
  return null;
}

function whichPsql() {
  const brewPrefix = execFileSync("brew", ["--prefix", "libpq"], {
    encoding: "utf8",
  }).trim();
  const candidate = join(brewPrefix, "bin", "psql");
  if (existsSync(candidate)) return candidate;
  return "psql";
}

function runSqlFile(psql, dbUrl, filePath) {
  execFileSync(psql, [dbUrl, "-v", "ON_ERROR_STOP=1", "-f", filePath], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
}

function runSqlText(psql, dbUrl, sql) {
  return execFileSync(psql, [dbUrl, "-v", "ON_ERROR_STOP=1", "-Atc", sql], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  }).trim();
}

function buildPhase1Sql({ presidentUserId }) {
  const m025 = readFileSync(
    resolve(ROOT, "supabase/migrations/025_device_auth_and_lock.sql"),
    "utf8"
  );
  const m027 = readFileSync(
    resolve(ROOT, "supabase/migrations/027_schedule_entry_type_other.sql"),
    "utf8"
  );
  const adminBlock = presidentUserId
    ? `
-- 社長専用アカウントのみ admin（共用は触らない）
DO $$
DECLARE
  target uuid := '${presidentUserId}'::uuid;
  dn text;
BEGIN
  SELECT display_name INTO dn FROM public.app_allowed_users WHERE user_id = target;
  IF dn IS NULL THEN
    RAISE EXCEPTION 'president user_id not in app_allowed_users';
  END IF;
  IF dn ~* '(管理者用|共用|共有|shared|common)' THEN
    RAISE EXCEPTION 'refusing to grant admin to shared-like account: %', dn;
  END IF;
  IF dn !~ '社長' THEN
    RAISE EXCEPTION 'refusing admin: display_name must contain 社長, got %', dn;
  END IF;
  UPDATE public.app_allowed_users SET role = 'admin' WHERE user_id = target AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin update matched 0 rows';
  END IF;
END $$;
`
    : `
-- 社長専用 UUID 未指定のため admin 付与はスキップ（全員 staff のまま）
SELECT 'admin_grant_skipped' AS admin_status;
`;

  return `-- phase1 auto pack (025 + 027 + verify + optional admin)
-- generated; do not commit secrets
${m025}

${m027}

-- ===== verify =====
SELECT to_regclass('public.registered_devices') AS registered_devices,
       to_regclass('public.device_registration_codes') AS device_registration_codes,
       to_regclass('public.device_unlock_sessions') AS device_unlock_sessions,
       to_regprocedure('public.is_app_admin()') AS is_app_admin;

SELECT column_name FROM information_schema.columns
WHERE table_schema='public' AND table_name='app_allowed_users' AND column_name='role';

SELECT table_name, grantee
FROM information_schema.role_table_grants
WHERE table_schema='public'
  AND table_name IN ('registered_devices','device_registration_codes','device_unlock_sessions','auth_rate_limits','device_audit_logs')
  AND grantee IN ('anon','authenticated');

SELECT pg_get_constraintdef(c.oid) AS entry_type_check
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname='public' AND t.relname='schedules' AND c.contype='c'
  AND pg_get_constraintdef(c.oid) LIKE '%entry_type%';

SELECT entry_type, COUNT(*)::int AS cnt FROM public.schedules GROUP BY entry_type ORDER BY 1;

${adminBlock}

SELECT user_id, role, is_active, display_name
FROM public.app_allowed_users
ORDER BY display_name;
`;
}

async function ensureLockAssets(supabase) {
  const { data: buckets, error: listErr } = await supabase.storage.listBuckets();
  if (listErr) throw new Error(`listBuckets: ${listErr.message}`);
  const exists = (buckets || []).some((b) => b.name === BUCKET || b.id === BUCKET);
  if (!exists) {
    const { error } = await supabase.storage.createBucket(BUCKET, {
      public: false,
      fileSizeLimit: 5 * 1024 * 1024,
      allowedMimeTypes: ["image/png", "image/svg+xml"],
    });
    if (error) throw new Error(`createBucket: ${error.message}`);
    log("storage_bucket_created", { bucket: BUCKET });
  } else {
    log("storage_bucket_exists", { bucket: BUCKET });
  }

  const localDir = resolve(ROOT, "data/lock-assets");
  const uploaded = [];
  const failed = [];
  for (const name of ASSETS) {
    const filePath = join(localDir, name);
    if (!existsSync(filePath)) {
      failed.push({ name, error: "local file missing" });
      continue;
    }
    const body = readFileSync(filePath);
    const contentType = name.endsWith(".svg")
      ? "image/svg+xml"
      : "image/png";
    const { error } = await supabase.storage.from(BUCKET).upload(name, body, {
      contentType,
      upsert: true,
    });
    if (error) failed.push({ name, error: error.message });
    else uploaded.push({ name, bytes: body.length });
  }

  const { data: listed, error: listObjErr } = await supabase.storage
    .from(BUCKET)
    .list("", { limit: 100 });
  if (listObjErr) throw new Error(`list objects: ${listObjErr.message}`);
  const names = (listed || []).map((x) => x.name).filter(Boolean).sort();
  const missing = ASSETS.filter((a) => !names.includes(a));
  return { uploaded, failed, names, missing };
}

async function inspectAccounts(supabase) {
  const { data: allowed, error } = await supabase
    .from("app_allowed_users")
    .select("user_id, display_name, is_active");
  if (error) throw new Error(error.message);
  return (allowed || []).map((a) => ({
    user_id: a.user_id,
    display_name: a.display_name,
    is_active: a.is_active,
    shared_like: SHARED_NAME_RE.test(a.display_name || ""),
    president_like: PRESIDENT_NAME_RE.test(a.display_name || ""),
  }));
}

async function main() {
  loadEnvLocal();
  const args = parseArgs(process.argv.slice(2));
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error("Supabase URL / SERVICE_ROLE_KEY 不足");
  }

  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const accounts = await inspectAccounts(supabase);
  log("accounts", {
    count: accounts.length,
    rows: accounts.map((a) => ({
      user_id: a.user_id,
      display_name: a.display_name,
      is_active: a.is_active,
      shared_like: a.shared_like,
      president_like: a.president_like,
    })),
  });

  let presidentUserId = args.presidentUserId;
  if (presidentUserId) {
    const row = accounts.find((a) => a.user_id === presidentUserId);
    if (!row) throw new Error("president user_id not in app_allowed_users");
    if (row.shared_like) {
      throw new Error("拒否: 共用らしいアカウントには admin を付けません");
    }
    if (!row.president_like) {
      throw new Error("拒否: display_name に「社長」がありません");
    }
  } else {
    const presidents = accounts.filter((a) => a.president_like && !a.shared_like);
    if (presidents.length === 1) presidentUserId = presidents[0].user_id;
  }

  if (!presidentUserId) {
    log("admin_grant", {
      status: "skipped",
      reason:
        "社長専用の app_allowed_users 行が無い（または共用のみ）。025適用後も admin は付けません。",
    });
  } else {
    log("admin_grant", { status: "will_grant", user_id: presidentUserId });
  }

  // SQL pack to git-ignored Documents
  const outDir = join(homedir(), "Documents/zaiko-starter-backups/phase1-work");
  mkdirSync(outDir, { recursive: true });
  const sqlPath = join(outDir, "phase1-025-027.sql");
  const sql = buildPhase1Sql({ presidentUserId });
  writeFileSync(sqlPath, sql, "utf8");
  chmodSync(sqlPath, 0o600);
  log("sql_pack_written", { path: sqlPath, bytes: Buffer.byteLength(sql) });

  if (!args.skipSql) {
    const dbUrl = resolveDbUrl();
    if (!dbUrl) {
      log("sql_apply", {
        status: "blocked",
        reason: "SUPABASE_DB_URL 未設定",
        need: [
          "ターミナルで export SUPABASE_DB_URL=…（チャット禁止）",
          "または ~/Documents/zaiko-starter-backups/.supabase-db-url に1行保存 (chmod 600)",
          `その後: node scripts/phase1-apply.mjs --skip-storage`,
        ],
      });
    } else {
      const psql = whichPsql();
      try {
        const stdout = execFileSync(
          psql,
          [dbUrl, "-v", "ON_ERROR_STOP=1", "-f", sqlPath],
          { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }
        );
        // 秘密を含みうるため全文は出さない
        log("sql_apply", {
          status: "ok",
          stdout_chars: stdout.length,
          verify_hint: "registered_devices / other constraint / admin rows",
        });
        const verify = runSqlText(
          psql,
          dbUrl,
          `SELECT json_build_object(
            'registered_devices', to_regclass('public.registered_devices') IS NOT NULL,
            'is_app_admin', to_regprocedure('public.is_app_admin()') IS NOT NULL,
            'other_in_check', EXISTS (
              SELECT 1 FROM pg_constraint c
              JOIN pg_class t ON t.oid=c.conrelid
              JOIN pg_namespace n ON n.oid=t.relnamespace
              WHERE n.nspname='public' AND t.relname='schedules' AND c.contype='c'
                AND pg_get_constraintdef(c.oid) LIKE '%other%'
            ),
            'admin_count', (SELECT COUNT(*) FROM public.app_allowed_users WHERE role='admin'),
            'admin_names', (SELECT coalesce(json_agg(display_name), '[]'::json) FROM public.app_allowed_users WHERE role='admin')
          );`
        );
        log("sql_verify", { raw: verify });
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        const stderr =
          "stderr" in e && typeof e.stderr === "string"
            ? e.stderr.slice(0, 500)
            : "";
        log("sql_apply", {
          status: "error",
          message: err.message.slice(0, 200),
          stderr_preview: stderr.replace(/postgresql:\/\/[^\s]+/gi, "postgresql://***"),
        });
        process.exitCode = 1;
        return;
      }
    }
  }

  if (!args.skipStorage) {
    try {
      const result = await ensureLockAssets(supabase);
      log("storage_upload", result);
      if (result.failed.length || result.missing.length) {
        process.exitCode = 1;
        log("stop", { reason: "storage incomplete" });
        return;
      }
    } catch (e) {
      log("storage_upload", {
        status: "error",
        message: e instanceof Error ? e.message : String(e),
      });
      process.exitCode = 1;
      return;
    }
  }

  // env prep note (no secrets)
  const envNote = join(outDir, "vercel-env-checklist.txt");
  writeFileSync(
    envNote,
    [
      "Vercel Production に設定（両プロジェクト同一 pepper/座標）",
      "- SUPABASE_SERVICE_ROLE_KEY  (blau で未設定なら必須)",
      "- DEVICE_AUTH_PEPPER         (.env.local と同じ本番用を用意。DEV用と混同しない)",
      "- FORKLIFT_TARGET_X/Y/RX/RY",
      "入れない: DEVICE_AUTH_DISABLE_LEGACY_BYPASS, DEVICE_AUTH_DEV_*",
      "再デプロイは工程②",
      "",
    ].join("\n"),
    "utf8"
  );
  log("env_checklist", { path: envNote });
  log("done", { presidentUserId: presidentUserId || null });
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
