/**
 * 工程①: 端末管理の共有専用アカウント作成 + role=admin
 *
 * - 業務用「管理者用」など既存共用は staff のまま（admin にしない）
 * - 025/027 は再実行しない
 * - 秘密は Git 外ファイルのみ（チャットに出さない）
 *
 *   node scripts/phase1-device-admin.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const WORK = join(homedir(), "Documents/zaiko-starter-backups/phase1-work");
const ADMIN_DISPLAY = "端末管理用";
/** 業務用として admin にしてはいけない表示名 */
const BUSINESS_SHARED_RE = /^(管理者用)$|業務共用|事務所用|iPad用/i;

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

function log(event, detail = {}) {
  console.log(JSON.stringify({ event, ...detail }));
}

function loadOptionalCreds() {
  const p = join(WORK, "device-admin.env");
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

async function main() {
  loadEnvLocal();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error("Supabase admin env missing");

  const sb = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: all, error: listErr } = await sb
    .from("app_allowed_users")
    .select("user_id, display_name, is_active, role");
  if (listErr) {
    throw new Error(
      `app_allowed_users 読取失敗（025未適用の可能性）: ${listErr.message}`
    );
  }

  const business = (all || []).filter((r) =>
    BUSINESS_SHARED_RE.test(r.display_name || "")
  );
  log("business_shared_keep_staff", {
    names: business.map((b) => b.display_name),
    roles: business.map((b) => b.role),
  });

  // 既に端末管理用があるか
  let row = (all || []).find((r) => r.display_name === ADMIN_DISPLAY);

  const fileCreds = loadOptionalCreds();
  let email =
    process.env.DEVICE_ADMIN_EMAIL ||
    fileCreds.DEVICE_ADMIN_EMAIL ||
    "";
  let password =
    process.env.DEVICE_ADMIN_PASSWORD ||
    fileCreds.DEVICE_ADMIN_PASSWORD ||
    "";

  let userId = row?.user_id || null;

  if (!userId) {
    if (!email) {
      // プロジェクト固有のローカル部（秘密ではない識別子）
      const ref = new URL(url).hostname.split(".")[0].slice(0, 8);
      email = `device-admin+${ref}@admin.zaiko.local`;
    }
    if (!password) {
      password = randomBytes(24).toString("base64url");
    }

    const { data: listed, error: authListErr } = await sb.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    });
    if (authListErr) throw new Error(authListErr.message);
    const byEmail = (listed?.users || []).find(
      (u) => (u.email || "").toLowerCase() === email.toLowerCase()
    );

    if (byEmail) {
      userId = byEmail.id;
      // 業務共用と同一なら拒否
      if (business.some((b) => b.user_id === userId)) {
        throw new Error("拒否: 業務用共用アカウントと同じ user です");
      }
      log("auth_reused", { user_id: userId });
    } else {
      const { data: created, error: createErr } = await sb.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          display_name: ADMIN_DISPLAY,
          purpose: "device_admin_shared",
        },
      });
      if (createErr) throw new Error(`createUser: ${createErr.message}`);
      userId = created.user.id;
      log("auth_created", { user_id: userId, display_name: ADMIN_DISPLAY });
    }

    mkdirSync(WORK, { recursive: true });
    const credPath = join(WORK, "device-admin-credentials.txt");
    writeFileSync(
      credPath,
      [
        "# 端末管理の共有専用アカウント（Git禁止・チャット禁止）",
        `# /admin/login 用。業務ログイン「管理者用」とは別。`,
        `display_name=${ADMIN_DISPLAY}`,
        `email=${email}`,
        `password=${password}`,
        `user_id=${userId}`,
        `created_at=${new Date().toISOString()}`,
        "",
      ].join("\n"),
      { mode: 0o600 }
    );
    chmodSync(credPath, 0o600);
    log("credentials_saved", { path: credPath });
  } else {
    userId = row.user_id;
    if (business.some((b) => b.user_id === userId)) {
      throw new Error("拒否: 端末管理用が業務共用と同一です");
    }
    log("allowed_row_exists", { user_id: userId, role: row.role });
  }

  if (business.some((b) => b.user_id === userId)) {
    throw new Error("拒否: 業務用共用に admin は付けません");
  }

  const { error: upsertErr } = await sb.from("app_allowed_users").upsert(
    {
      user_id: userId,
      display_name: ADMIN_DISPLAY,
      is_active: true,
      role: "admin",
    },
    { onConflict: "user_id" }
  );
  if (upsertErr) throw new Error(`upsert: ${upsertErr.message}`);

  // 業務共用を明示的に staff に戻す（誤って admin なら修正）
  for (const b of business) {
    if (b.role === "admin") {
      const { error } = await sb
        .from("app_allowed_users")
        .update({ role: "staff" })
        .eq("user_id", b.user_id);
      if (error) throw new Error(`demote business shared: ${error.message}`);
      log("demoted_business_shared_to_staff", { display_name: b.display_name });
    }
  }

  const { data: finalRows, error: finalErr } = await sb
    .from("app_allowed_users")
    .select("user_id, display_name, is_active, role")
    .order("display_name");
  if (finalErr) throw new Error(finalErr.message);

  const admins = (finalRows || []).filter((r) => r.role === "admin");
  const bad = admins.filter((a) => BUSINESS_SHARED_RE.test(a.display_name || ""));
  if (bad.length) {
    throw new Error("異常: 業務用共用が admin のままです");
  }
  if (admins.length !== 1 || admins[0].display_name !== ADMIN_DISPLAY) {
    throw new Error(
      `admin は「${ADMIN_DISPLAY}」1名のみである必要があります（実際: ${admins.map((a) => a.display_name).join(",") || "なし"}）`
    );
  }

  log("ok", {
    admin: { display_name: ADMIN_DISPLAY, user_id: userId },
    staff_business: business.map((b) => b.display_name),
    all: (finalRows || []).map((r) => ({
      display_name: r.display_name,
      role: r.role,
      is_active: r.is_active,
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
