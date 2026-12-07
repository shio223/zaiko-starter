/**
 * 工程①: 社長専用 Auth アカウント作成 + app_allowed_users(admin)
 *
 * - 共用（管理者用 等）は変更しない
 * - 025 適用後に実行（role 列が必要）
 * - 025/027 本体は再実行しない
 *
 * 実行（ターミナルで対話入力。チャットに秘密を貼らない）:
 *   node scripts/phase1-president-admin.mjs
 *
 * または非対話（Git 外ファイル）:
 *   ~/Documents/zaiko-starter-backups/phase1-work/president.env
 *   に次を記載（chmod 600）:
 *     PRESIDENT_EMAIL=...
 *     PRESIDENT_PASSWORD=...
 */
import { createClient } from "@supabase/supabase-js";
import { createInterface } from "node:readline";
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";

const SHARED_RE = /管理者用|共用|共有|shared|common/i;
const WORK = join(homedir(), "Documents/zaiko-starter-backups/phase1-work");

function loadEnvLocal() {
  const path = resolve(process.cwd(), ".env.local");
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

function loadPresidentEnvFile() {
  const p = join(WORK, "president.env");
  if (!existsSync(p)) return {};
  const out = {};
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

function question(rl, prompt, { silent = false } = {}) {
  if (!silent) {
    return new Promise((resolvePromise) => {
      rl.question(prompt, resolvePromise);
    });
  }
  return new Promise((resolvePromise) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    let buf = "";
    const onData = (char) => {
      const s = char.toString("utf8");
      if (s === "\n" || s === "\r" || s === "\u0004") {
        stdin.setRawMode?.(false);
        stdin.removeListener("data", onData);
        process.stdout.write("\n");
        resolvePromise(buf);
        return;
      }
      if (s === "\u0003") process.exit(130);
      if (s === "\u007f" || s === "\b") {
        buf = buf.slice(0, -1);
        return;
      }
      buf += s;
    };
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

function log(event, detail = {}) {
  console.log(JSON.stringify({ event, ...detail }));
}

async function main() {
  loadEnvLocal();
  const fileEnv = loadPresidentEnvFile();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error("Supabase admin env missing");

  const sb = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 025 role 列チェック
  const { data: roleProbe, error: roleErr } = await sb
    .from("app_allowed_users")
    .select("user_id, display_name, is_active, role")
    .limit(5);
  if (roleErr) {
    throw new Error(
      `app_allowed_users.role を読めません（025未適用の可能性）: ${roleErr.message}`
    );
  }

  const shared = (roleProbe || []).filter((r) => SHARED_RE.test(r.display_name || ""));
  log("shared_accounts_untouched", {
    count: shared.length,
    names: shared.map((s) => s.display_name),
  });

  // 既存の社長行
  const { data: existingPresident } = await sb
    .from("app_allowed_users")
    .select("user_id, display_name, is_active, role")
    .ilike("display_name", "%社長%")
    .maybeSingle();

  if (existingPresident && SHARED_RE.test(existingPresident.display_name || "")) {
    throw new Error("社長名が共用パターンと衝突しています。手動確認が必要です。");
  }

  let email = process.env.PRESIDENT_EMAIL || fileEnv.PRESIDENT_EMAIL || "";
  let password =
    process.env.PRESIDENT_PASSWORD || fileEnv.PRESIDENT_PASSWORD || "";

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (!email) {
      email = (await question(rl, "社長専用メールアドレス: ")).trim();
    }
    if (!password) {
      password = await question(rl, "社長専用パスワード（画面に出ません）: ", {
        silent: true,
      });
      if (!password) {
        password = randomBytes(18).toString("base64url");
        mkdirSync(WORK, { recursive: true });
        const credPath = join(WORK, "president-credentials.txt");
        writeFileSync(
          credPath,
          [
            "# 社長専用ログイン（Git禁止・チャット禁止）",
            `email=${email}`,
            `password=${password}`,
            `created_at=${new Date().toISOString()}`,
            "",
          ].join("\n"),
          { mode: 0o600 }
        );
        chmodSync(credPath, 0o600);
        log("password_generated", { saved_to: credPath });
      }
    }
  } finally {
    rl.close();
  }

  if (!email || !password) throw new Error("email/password required");
  if (password.length < 8) throw new Error("password too short");

  let userId = existingPresident?.user_id || null;

  if (!userId) {
    // email で既存 Auth を探す
    const { data: listed, error: listErr } = await sb.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    });
    if (listErr) throw new Error(listErr.message);
    const found = (listed?.users || []).find(
      (u) => (u.email || "").toLowerCase() === email.toLowerCase()
    );
    if (found) {
      userId = found.id;
      log("auth_user_exists", { user_id: userId });
    } else {
      const { data: created, error: createErr } = await sb.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: "社長", role_hint: "president" },
      });
      if (createErr) throw new Error(`createUser: ${createErr.message}`);
      userId = created.user.id;
      log("auth_user_created", { user_id: userId });
    }
  } else {
    log("allowed_president_exists", {
      user_id: userId,
      role: existingPresident.role,
    });
  }

  // 共用アカウントの user_id と一致したら中止
  const sharedIds = new Set(
    (roleProbe || [])
      .filter((r) => SHARED_RE.test(r.display_name || ""))
      .map((r) => r.user_id)
  );
  // 全件再取得して共用を広く拒否
  const { data: allAllowed } = await sb
    .from("app_allowed_users")
    .select("user_id, display_name, role");
  for (const row of allAllowed || []) {
    if (SHARED_RE.test(row.display_name || "")) sharedIds.add(row.user_id);
  }
  if (sharedIds.has(userId)) {
    throw new Error("拒否: 対象が共用アカウントです。管理者権限は付けません。");
  }

  const { error: upsertErr } = await sb.from("app_allowed_users").upsert(
    {
      user_id: userId,
      display_name: "社長",
      is_active: true,
      role: "admin",
    },
    { onConflict: "user_id" }
  );
  if (upsertErr) throw new Error(`upsert allowed: ${upsertErr.message}`);

  // 共用が admin になっていないこと
  const { data: admins, error: admErr } = await sb
    .from("app_allowed_users")
    .select("user_id, display_name, role, is_active")
    .eq("role", "admin");
  if (admErr) throw new Error(admErr.message);

  const bad = (admins || []).filter((a) => SHARED_RE.test(a.display_name || ""));
  if (bad.length) {
    throw new Error("異常: 共用アカウントが admin です。手作業で確認してください。");
  }

  log("admin_ok", {
    admin_count: (admins || []).length,
    admins: (admins || []).map((a) => ({
      user_id: a.user_id,
      display_name: a.display_name,
      is_active: a.is_active,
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
