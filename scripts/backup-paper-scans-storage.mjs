/**
 * paper-scans Storage の読み取り専用バックアップ
 *
 * 使い方（リポジトリ直下）:
 *   node scripts/backup-paper-scans-storage.mjs
 *   node scripts/backup-paper-scans-storage.mjs --out "$HOME/Documents/zaiko-starter-backups/…/storage-files/paper-scans"
 *
 * - .env.local の NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY を使用
 * - 本番への書き込みなし（list / download / SELECT のみ）
 * - 秘密鍵・接続文字列はログに出さない
 * - 保存先は Git 管理外を指定すること
 */
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const BUCKET = "paper-scans";
const EXPECTED_COUNT = 126;

function loadEnv() {
  const path = resolve(process.cwd(), ".env.local");
  if (!existsSync(path)) {
    throw new Error(".env.local が見つかりません");
  }
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const key = t.slice(0, i).trim();
    let val = t.slice(i + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

function parseArgs(argv) {
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && argv[i + 1]) {
      out = resolve(argv[++i]);
    }
  }
  if (!out) {
    out = resolve(
      process.env.HOME || "",
      "Documents/zaiko-starter-backups/20261206-222103/storage-files/paper-scans"
    );
  }
  return { out };
}

function assertOutsideGit(outDir) {
  const repoRoot = resolve(process.cwd());
  if (outDir === repoRoot || outDir.startsWith(repoRoot + "/")) {
    throw new Error(
      "保存先がリポジトリ配下です。Git 管理外（例: ~/Documents/zaiko-starter-backups/…）を指定してください"
    );
  }
}

function ensureDir(filePath) {
  mkdirSync(dirname(filePath), { recursive: true });
}

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * 1) PostgREST（Accept-Profile: storage）で objects を列挙
 * 2) だめなら Storage list API を再帰
 */
async function listAllObjects(supabase, url, serviceKey) {
  const viaRest = await listObjectsViaRest(url, serviceKey);
  if (viaRest) return viaRest;
  return listObjectsViaStorageApi(supabase);
}

async function listObjectsViaRest(url, serviceKey) {
  const base = url.replace(/\/$/, "");
  const pageSize = 1000;
  let offset = 0;
  const rows = [];
  for (;;) {
    const endpoint =
      `${base}/rest/v1/objects` +
      `?bucket_id=eq.${encodeURIComponent(BUCKET)}` +
      `&select=id,bucket_id,name,created_at,updated_at,metadata,path_tokens` +
      `&order=name.asc` +
      `&limit=${pageSize}&offset=${offset}`;
    const res = await fetch(endpoint, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Accept: "application/json",
        "Accept-Profile": "storage",
      },
    });
    if (!res.ok) {
      return null;
    }
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) break;
    for (const row of data) {
      if (row?.name) {
        rows.push({
          name: row.name,
          id: row.id,
          metadata: row.metadata,
          updated_at: row.updated_at,
          created_at: row.created_at,
          path_tokens: row.path_tokens,
        });
      }
    }
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}

async function listObjectsViaStorageApi(supabase) {
  const files = [];

  async function walk(prefix) {
    const pageSize = 100;
    let offset = 0;
    for (;;) {
      const { data, error } = await supabase.storage.from(BUCKET).list(prefix, {
        limit: pageSize,
        offset,
        sortBy: { column: "name", order: "asc" },
      });
      if (error) {
        throw new Error(
          `storage list 失敗 (${prefix || "/"}): ${error.message}`
        );
      }
      if (!data?.length) break;

      for (const entry of data) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.id === null) {
          await walk(path);
          continue;
        }
        if (entry.name === ".emptyFolderPlaceholder") continue;
        files.push({
          name: path,
          id: entry.id,
          metadata: entry.metadata,
          updated_at: entry.updated_at,
          created_at: entry.created_at,
        });
      }

      if (data.length < pageSize) break;
      offset += pageSize;
    }
  }

  await walk("");
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

async function downloadOne(supabase, objectName, destFile) {
  const { data, error } = await supabase.storage.from(BUCKET).download(objectName);
  if (error) {
    return { ok: false, error: error.message };
  }
  if (!data) {
    return { ok: false, error: "empty body" };
  }
  ensureDir(destFile);
  const buf = Buffer.from(await data.arrayBuffer());
  writeFileSync(destFile, buf);
  const st = statSync(destFile);
  return {
    ok: true,
    bytes: st.size,
    sha256: sha256Buffer(buf),
  };
}

async function fetchBucketRow(supabase) {
  // storage schema が REST で開いていない環境向け: list の成否で bucket 存在を確認
  const { data, error } = await supabase.storage.from(BUCKET).list("", {
    limit: 1,
  });
  if (error) {
    return {
      bucket: { id: BUCKET, name: BUCKET },
      listProbeError: error.message,
    };
  }
  return {
    bucket: {
      id: BUCKET,
      name: BUCKET,
      public: false,
      note: "details via Storage API list probe (REST storage schema not exposed)",
      listProbeSampleCount: data?.length ?? 0,
    },
  };
}

function writePoliciesReference(metaDir) {
  const migrationPath = resolve(
    process.cwd(),
    "supabase/migrations/021_create_paper_scans.sql"
  );
  let excerpt = "";
  if (existsSync(migrationPath)) {
    const full = readFileSync(migrationPath, "utf8");
    const start = full.indexOf("-- 3) Storage ポリシー");
    excerpt =
      start >= 0
        ? full.slice(start).trim() + "\n"
        : "-- (021 からポリシー節を抽出できませんでした)\n";
  }
  const header = `# paper-scans Storage ポリシー控え
#
# 本番からのライブ pg_policies ダンプは、DB 直結が必要なため別途任意。
# アプリが依拠する定義のソースオブトゥルースは 021_create_paper_scans.sql。
# 以下はその抜粋（読み取り用コピー。適用しないこと）。
#
`;
  writeFileSync(join(metaDir, "storage-policies-paper-scans.sql.txt"), header + excerpt, "utf8");
}

async function dumpLivePoliciesIfDbUrl(metaDir) {
  const dbUrl = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || "";
  if (!dbUrl) {
    writeFileSync(
      join(metaDir, "storage-policies-live.txt"),
      [
        "live pg_policies: SKIPPED",
        "reason: SUPABASE_DB_URL / DATABASE_URL が未設定",
        "fallback: storage-policies-paper-scans.sql.txt（021 抜粋）を使用",
        "",
        "任意: 手元で読取専用に実行して同ファイルへリダイレクト可（パスワードをチャットに出さない）:",
        `psql \"$DB_URL\" -Atc \"SELECT schemaname||'.'||tablename||'|'||policyname||'|'||roles::text||'|'||cmd FROM pg_policies WHERE schemaname='storage' ORDER BY 1,2;\"`,
        "",
      ].join("\n"),
      "utf8"
    );
    return { livePolicies: false };
  }

  // 子プロセスで psql（秘密を argv に長時間残さないよう env 経由）
  const { spawnSync } = await import("node:child_process");
  const sql = `
SELECT json_agg(row_to_json(p) ORDER BY p.policyname)
FROM (
  SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
  FROM pg_policies
  WHERE schemaname = 'storage'
) p;
`.trim();
  const res = spawnSync("psql", [dbUrl, "-v", "ON_ERROR_STOP=1", "-Atc", sql], {
    encoding: "utf8",
    env: { ...process.env, PGPASSWORD: undefined },
  });
  if (res.status !== 0) {
    writeFileSync(
      join(metaDir, "storage-policies-live.txt"),
      `live pg_policies: FAILED\nstderr: (redacted length ${String(res.stderr || "").length})\n`,
      "utf8"
    );
    return { livePolicies: false, error: true };
  }
  writeFileSync(join(metaDir, "storage-policies-live.json"), res.stdout || "null", "utf8");
  writeFileSync(
    join(metaDir, "storage-policies-live.txt"),
    "live pg_policies: OK (see storage-policies-live.json)\n",
    "utf8"
  );
  return { livePolicies: true };
}

function redactHost(url) {
  try {
    const u = new URL(url);
    return u.host;
  } catch {
    return "(invalid-url)";
  }
}

async function main() {
  loadEnv();
  const { out } = parseArgs(process.argv.slice(2));
  assertOutsideGit(out);

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が不足しています");
  }

  const metaDir = resolve(out, "..", "_meta");
  mkdirSync(out, { recursive: true });
  mkdirSync(metaDir, { recursive: true });

  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const startedAt = new Date().toISOString();
  const bucketInfo = await fetchBucketRow(supabase);
  const objects = await listAllObjects(supabase, url, serviceKey);

  writeFileSync(
    join(metaDir, "storage-buckets.json"),
    JSON.stringify(bucketInfo, null, 2) + "\n",
    "utf8"
  );
  writeFileSync(
    join(metaDir, "storage-objects.json"),
    JSON.stringify(
      {
        bucket: BUCKET,
        count: objects.length,
        objects: objects.map((o) => ({
          id: o.id,
          name: o.name,
          created_at: o.created_at,
          updated_at: o.updated_at,
          metadata: o.metadata,
          path_tokens: o.path_tokens,
        })),
      },
      null,
      2
    ) + "\n",
    "utf8"
  );

  writePoliciesReference(metaDir);
  const policyLive = await dumpLivePoliciesIfDbUrl(metaDir);

  // メタ data-only 相当（JSON）。pg_dump は任意でユーザーが別途可
  writeFileSync(
    join(metaDir, "README.txt"),
    [
      "paper-scans storage backup meta",
      `started_at: ${startedAt}`,
      `api_host: ${redactHost(url)}`,
      `object_count_listed: ${objects.length}`,
      `expected_count: ${EXPECTED_COUNT}`,
      `files_dir: ${out}`,
      `live_policies: ${policyLive.livePolicies ? "yes" : "no"}`,
      "",
      "Secrets are not stored in this folder.",
      "Do not commit this directory to git.",
      "",
    ].join("\n"),
    "utf8"
  );

  const ok = [];
  const failed = [];

  for (const obj of objects) {
    const name = obj.name;
    if (!name || name.endsWith("/")) {
      continue;
    }
    const dest = join(out, name);
    try {
      const result = await downloadOne(supabase, name, dest);
      if (!result.ok) {
        failed.push({ name, error: result.error });
        console.log(JSON.stringify({ event: "fail", name, error: result.error }));
      } else {
        ok.push({ name, bytes: result.bytes, sha256: result.sha256 });
        console.log(
          JSON.stringify({ event: "ok", name, bytes: result.bytes })
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      failed.push({ name, error: msg });
      console.log(JSON.stringify({ event: "fail", name, error: msg }));
    }
  }

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    apiHost: redactHost(url),
    bucket: BUCKET,
    listed: objects.length,
    expected: EXPECTED_COUNT,
    downloadedOk: ok.length,
    failed: failed.length,
    countMatch: objects.length === EXPECTED_COUNT && failed.length === 0 && ok.length === EXPECTED_COUNT,
    failedFiles: failed,
    outDir: out,
    metaDir,
  };

  writeFileSync(join(metaDir, "download-manifest.json"), JSON.stringify({ summary, ok }, null, 2) + "\n");
  writeFileSync(
    join(metaDir, "SUMMARY.txt"),
    [
      `listed=${summary.listed}`,
      `expected=${summary.expected}`,
      `downloaded_ok=${summary.downloadedOk}`,
      `failed=${summary.failed}`,
      `count_match=${summary.countMatch}`,
      ...failed.map((f) => `FAIL\t${f.name}\t${f.error}`),
      "",
    ].join("\n"),
    "utf8"
  );

  console.log(JSON.stringify({ event: "summary", ...summary }));

  if (!summary.countMatch) {
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(JSON.stringify({ event: "fatal", error: e instanceof Error ? e.message : String(e) }));
  process.exit(1);
});
