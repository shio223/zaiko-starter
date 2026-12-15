/**
 * 038 最終版セキュリティ確認付き PGlite 検証（本番非接続）
 *   node scripts/verify-038-announcements-local.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const results = [];

function ok(name, cond, detail = "") {
  results.push({ name, ok: Boolean(cond), detail });
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) throw new Error(`Assertion failed: ${name}`);
}

async function q(db, sql, params = []) {
  return db.query(sql, params);
}

async function scalar(db, sql, params = []) {
  const r = await q(db, sql, params);
  const row = r.rows[0];
  return row ? Object.values(row)[0] : null;
}

async function main() {
  const db = new PGlite();
  await db.exec(`
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    CREATE OR REPLACE FUNCTION public.zaiko_web_update_updated_at_column()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.updated_at = NOW(); RETURN NEW; END $$;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY);
    CREATE TABLE public.registered_devices (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      token_hash TEXT NOT NULL UNIQUE,
      ownership_type TEXT NOT NULL CHECK (ownership_type IN ('personal','shared')),
      external_line_number TEXT NULL,
      registered_display_name TEXT NOT NULL DEFAULT '',
      device_type TEXT NOT NULL DEFAULT 'smartphone',
      device_label TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      access_mode TEXT NOT NULL DEFAULT 'standard',
      failed_unlock_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TIMESTAMPTZ NULL,
      registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      registered_by UUID NULL,
      last_used_at TIMESTAMPTZ NULL,
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
      revoked_at TIMESTAMPTZ NULL,
      revoked_by UUID NULL,
      revoked_reason TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await db.exec(
    readFileSync(join(root, "supabase/migrations/038_announcements.sql"), "utf8")
  );

  const invoker = await scalar(
    db,
    `SELECT prosecdef FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname='public' AND p.proname='ack_app_announcement'`
  );
  ok("ack_app_announcement is SECURITY INVOKER", invoker === false);

  const createInvoker = await scalar(
    db,
    `SELECT prosecdef FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname='public' AND p.proname='create_app_announcement'`
  );
  ok("create_app_announcement is SECURITY INVOKER", createInvoker === false);

  const bao1 = (
    await q(
      db,
      `INSERT INTO registered_devices (token_hash, ownership_type, external_line_number, registered_display_name, device_label)
       VALUES ('a','personal','26','バオ','phone') RETURNING *`
    )
  ).rows[0];
  const bao2 = (
    await q(
      db,
      `INSERT INTO registered_devices (token_hash, ownership_type, external_line_number, registered_display_name, device_label)
       VALUES ('a2','personal','26','バオ','tablet') RETURNING *`
    )
  ).rows[0];
  const anna = (
    await q(
      db,
      `INSERT INTO registered_devices (token_hash, ownership_type, external_line_number, registered_display_name, device_label)
       VALUES ('n','personal','14','杏菜','杏菜') RETURNING *`
    )
  ).rows[0];
  const shared = (
    await q(
      db,
      `INSERT INTO registered_devices (token_hash, ownership_type, device_label, device_type)
       VALUES ('s','shared','IPAD1','tablet') RETURNING *`
    )
  ).rows[0];

  // 社員+同一人物の端末を両方指定しても、アプリ側は社員のみ残す想定。
  // DB でも重複が来た場合の確認優先を検証するため、意図的に両方入れるケースも見る。
  const overlapId = await scalar(
    db,
    `SELECT public.create_app_announcement($1,$2,'mixed',NULL,NULL,$3::jsonb)`,
    [
      "重複指定",
      "body",
      JSON.stringify([
        { target_type: "person", person_key: "line:26", label_snapshot: "バオ" },
        { target_type: "device", device_id: bao1.id, label_snapshot: "バオ-phone" },
        { target_type: "device", device_id: shared.id, label_snapshot: "IPAD1" },
      ]),
    ]
  );
  ok("overlap create recipient_count=3", Number(await scalar(db, `SELECT recipient_count FROM app_announcements WHERE id=$1`, [overlapId])) === 3);

  // 対象外は記録されない
  const out = await scalar(
    db,
    `SELECT public.ack_app_announcement($1,$2)`,
    [overlapId, anna.id]
  );
  ok("non-target ack rejected", out === "not_targeted");
  ok(
    "non-target created no ack row",
    Number(
      await scalar(
        db,
        `SELECT COUNT(*)::int FROM app_announcement_acks WHERE announcement_id=$1`,
        [overlapId]
      )
    ) === 0
  );

  // 社員対象あり → person 優先（端末指定と重複していても person ack）
  const ackBao = await scalar(
    db,
    `SELECT public.ack_app_announcement($1,$2)`,
    [overlapId, bao1.id]
  );
  ok("bao ack ok", ackBao === "ok");
  const baoAck = (
    await q(
      db,
      `SELECT * FROM app_announcement_acks WHERE announcement_id=$1 AND person_key='line:26'`,
      [overlapId]
    )
  ).rows[0];
  ok("person-scope ack created", Boolean(baoAck));
  ok("display_name from device row", baoAck.display_name === "バオ");
  ok(
    "no device-scope ack for bao phone when person preferred",
    Number(
      await scalar(
        db,
        `SELECT COUNT(*)::int FROM app_announcement_acks
         WHERE announcement_id=$1 AND device_id_snapshot=$2`,
        [overlapId, bao1.id]
      )
    ) === 0
  );

  // 別端末からも冪等（person 済み）
  const ackBao2 = await scalar(
    db,
    `SELECT public.ack_app_announcement($1,$2)`,
    [overlapId, bao2.id]
  );
  ok("second device ack idempotent", ackBao2 === "ok");
  ok(
    "still one person ack",
    Number(
      await scalar(
        db,
        `SELECT COUNT(*)::int FROM app_announcement_acks WHERE announcement_id=$1 AND person_key IS NOT NULL`,
        [overlapId]
      )
    ) === 1
  );

  // 確認人数: person 1 + shared device 未確認 → acked 1 / target 3
  // shared を確認すると 2
  await q(db, `SELECT public.ack_app_announcement($1,$2)`, [overlapId, shared.id]);
  const ackedUnits = Number(
    await scalar(
      db,
      `SELECT COUNT(*)::int FROM app_announcement_acks WHERE announcement_id=$1`,
      [overlapId]
    )
  );
  ok("acked units = person + shared (2)", ackedUnits === 2);
  // bao phone の device 行は未確認のまま残るが、運用上は作成時に重複除去する。
  // 残っていても person 確認済みなので社員側UXは消える。件数は snapshot のまま 3。
  ok(
    "recipient_count stays 3 despite overlap semantics",
    Number(await scalar(db, `SELECT recipient_count FROM app_announcements WHERE id=$1`, [overlapId])) === 3
  );

  // クライアントが偽の person_key を送れない（引数に存在しない）
  const argCount = await scalar(
    db,
    `SELECT pronargs FROM pg_proc p
     JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname='public' AND p.proname='ack_app_announcement'`
  );
  ok("ack RPC takes 2 args only (id + device)", Number(argCount) === 2);

  // 停止後は拒否
  await q(
    db,
    `UPDATE app_announcements SET status='stopped', stopped_at=NOW() WHERE id=$1`,
    [overlapId]
  );
  ok(
    "stopped rejects ack",
    (await scalar(db, `SELECT public.ack_app_announcement($1,$2)`, [overlapId, shared.id])) ===
      "stopped"
  );

  // 新規社員に過去配信なし
  const allId = await scalar(
    db,
    `SELECT public.create_app_announcement($1,$2,'all',NULL,NULL,$3::jsonb)`,
    [
      "全員",
      "x",
      JSON.stringify([
        { target_type: "person", person_key: "line:26", label_snapshot: "バオ" },
        { target_type: "person", person_key: "line:14", label_snapshot: "杏菜" },
      ]),
    ]
  );
  const kohei = (
    await q(
      db,
      `INSERT INTO registered_devices (token_hash, ownership_type, external_line_number, registered_display_name, device_label)
       VALUES ('k','personal','25','紘平','紘平') RETURNING *`
    )
  ).rows[0];
  ok(
    "new person cannot ack past all",
    (await scalar(db, `SELECT public.ack_app_announcement($1,$2)`, [allId, kohei.id])) ===
      "not_targeted"
  );

  // anon 拒否
  await db.exec(`SET ROLE anon`);
  let anonDenied = false;
  try {
    await q(db, `SELECT public.ack_app_announcement($1,$2)`, [allId, bao1.id]);
  } catch {
    anonDenied = true;
  }
  await db.exec(`RESET ROLE`);
  ok("anon cannot execute ack RPC", anonDenied);

  await db.exec(readFileSync(join(root, "supabase/rollback/038_rollback.sql"), "utf8"));
  ok(
    "rollback ok",
    (await scalar(db, `SELECT to_regclass('public.app_announcements')`)) === null
  );

  console.log(`\n=== Summary: ${results.length} assertions, all passed ===`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
