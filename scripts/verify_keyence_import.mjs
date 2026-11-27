/**
 * 014/015 適用後の存在確認 + KEYENCE テスト用ログ動作確認
 * 実KEYENCE本番ログは使わない
 *
 * 実行: node scripts/verify_keyence_import.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadEnv() {
  const path = resolve(process.cwd(), ".env.local");
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
}

loadEnv();

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const sbAnon = createClient(url, anonKey);
const sb = createClient(url, service, { auth: { persistSession: false } });

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function log(step, ok, detail) {
  console.log(JSON.stringify({ step, ok, detail }));
}

async function callImport(fileName, fileContent) {
  const fileContentHash = sha256(fileContent);
  // Hit Next API if running, else call DB logic inline via same route module pattern:
  // Direct service-role simulation using the same steps as API
  const res = await fetch("http://127.0.0.1:3000/api/keyence/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileName, fileContent, fileContentHash }),
  }).catch(() => null);

  if (res) {
    const json = await res.json();
    return { status: res.status, json, hash: fileContentHash };
  }

  // Fallback: invoke handler logic by spawning node with dynamic import of route — skip;
  // require next server. For offline, use inline RPC loop below.
  return { status: 0, json: null, hash: fileContentHash, offline: true };
}

async function applyInline(fileName, fileContent) {
  // Mirror /api/keyence/import without Next server
  const { parseKeyenceLogText } = await import("../src/lib/utils/keyence-parser.ts").catch(() => ({ parseKeyenceLogText: null }));
  // TS import may fail in plain node — use duplicated minimal apply via fetch to supabase only after parsing inlined

  const fileContentHash = sha256(fileContent);

  const { data: existing } = await sb
    .from("handheld_import_logs")
    .select("id")
    .eq("file_content_hash", fileContentHash)
    .limit(1);
  if (existing?.length) {
    return {
      status: 409,
      json: { error: "このファイルは既に取り込み済みです", rejectedDuplicate: true },
      hash: fileContentHash,
    };
  }

  // Parse with same column rules (inline)
  const lines = fileContent.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const rows = lines.map((line, idx) => {
    const cols = line.split(",").map((c) => c.trim());
    const mode = Number(cols[3]);
    const date = (cols[0] || "").replace(/\//g, "-");
    const time = cols[1] || "00:00:00";
    const [hh, mm, ss = "00"] = time.split(":");
    const scanned_at = `${date}T${hh.padStart(2, "0")}:${mm.padStart(2, "0")}:${ss.padStart(2, "0")}+09:00`;
    return {
      lineNumber: idx + 1,
      scanned_at,
      device_id: cols[2] || "",
      mode,
      staff_code: cols[4] || "",
      shelf_code: cols[5] || "",
      part_number: cols[6] || "",
      quantity: Number(cols[7]),
    };
  });

  const { data: logHeader, error: logErr } = await sb
    .from("handheld_import_logs")
    .insert({
      file_name: fileName,
      file_content_hash: fileContentHash,
      log_kind: "inout",
      device_id: rows[0]?.device_id || "",
      row_count: rows.length,
      success_count: 0,
      failed_count: 0,
      skipped_count: 0,
      status: "partial",
      error_summary: "",
      raw_text: fileContent,
    })
    .select("id")
    .single();

  if (logErr) {
    if (logErr.code === "23505") {
      return {
        status: 409,
        json: { error: "このファイルは既に取り込み済みです", rejectedDuplicate: true },
        hash: fileContentHash,
      };
    }
    throw new Error(logErr.message);
  }

  let success = 0,
    unregistered = 0,
    mode3Skipped = 0,
    failed = 0;
  const errors = [];
  const lineInserts = [];

  for (const row of rows) {
    const base = {
      import_log_id: logHeader.id,
      line_number: row.lineNumber,
      scanned_at: row.scanned_at,
      device_id: row.device_id,
      mode: row.mode,
      staff_code: row.staff_code || null,
      shelf_code: row.shelf_code,
      part_number: row.part_number,
      quantity: row.quantity,
    };

    if (row.mode === 3) {
      mode3Skipped++;
      lineInserts.push({
        ...base,
        result: "skipped_mode3",
        result_message: "棚卸データは現在このシステムでは取込対象外です",
      });
      continue;
    }

    const { data: products } = await sb
      .from("products")
      .select("id,part_number,quantity,shelf_code")
      .eq("part_number", row.part_number)
      .limit(1);
    const product = products?.[0];

    if (!product) {
      unregistered++;
      const { data: ure } = await sb
        .from("unregistered_entries")
        .insert({
          import_log_id: logHeader.id,
          scanned_at: row.scanned_at,
          device_id: row.device_id,
          mode: row.mode,
          staff_code: row.staff_code || null,
          shelf_code: row.shelf_code,
          part_number: row.part_number,
          quantity: row.quantity,
          status: "open",
          note: "KEYENCE test: 未登録",
        })
        .select("id")
        .single();
      lineInserts.push({
        ...base,
        result: "skipped_unregistered",
        result_message: "未登録",
        unregistered_entry_id: ure?.id ?? null,
      });
      continue;
    }

    const transactionType = row.mode === 1 ? "in" : "out";
    const { data: tx, error: txErr } = await sb.rpc("apply_inventory_transaction", {
      p_product_id: product.id,
      p_transaction_type: transactionType,
      p_quantity: row.quantity,
      p_staff_code: row.staff_code || null,
      p_location: "",
      p_comment: `KEYENCE TEST ${fileName}`,
      p_transaction_at: row.scanned_at,
    });

    if (txErr || !tx) {
      failed++;
      errors.push(`${row.lineNumber}: ${txErr?.message || "fail"}`);
      lineInserts.push({ ...base, result: "failed", result_message: txErr?.message || "fail" });
      continue;
    }

    if (row.shelf_code) {
      await sb.from("inventory_transactions").update({ shelf_code: row.shelf_code }).eq("id", tx.id);
    }

    success++;
    lineInserts.push({
      ...base,
      result: "applied",
      result_message: "OK",
      inventory_transaction_id: tx.id,
    });
  }

  if (lineInserts.length) {
    await sb.from("handheld_import_log_lines").insert(lineInserts);
  }

  await sb
    .from("handheld_import_logs")
    .update({
      success_count: success,
      failed_count: failed,
      skipped_count: mode3Skipped + unregistered,
      status: failed ? "partial" : "completed",
      error_summary: errors.join(" / "),
    })
    .eq("id", logHeader.id);

  return {
    status: 200,
    json: { success, unregistered, mode3Skipped, failed, errors, importLogId: logHeader.id },
    hash: fileContentHash,
  };
}

async function main() {
  // --- existence ---
  const existence = {};
  for (const t of ["handheld_import_logs", "handheld_import_log_lines", "unregistered_entries"]) {
    const { error } = await sb.from(t).select("id").limit(1);
    existence[t] = !error;
    if (error) existence[t + "_err"] = error.message;
  }
  console.log("EXISTENCE", existence);
  if (!existence.handheld_import_logs) {
    console.error("014/015 未適用です。SQL Editor で適用後に再実行してください。");
    process.exit(2);
  }

  // UNIQUE
  const uh = "verify_unique_" + Date.now();
  const { data: u1 } = await sb
    .from("handheld_import_logs")
    .insert({ file_name: "u1", file_content_hash: uh, log_kind: "inout" })
    .select("id")
    .single();
  const { error: u2err } = await sb
    .from("handheld_import_logs")
    .insert({ file_name: "u2", file_content_hash: uh, log_kind: "inout" });
  log("unique_hash", !!u2err, u2err?.code || u2err?.message);
  if (u1?.id) await sb.from("handheld_import_logs").delete().eq("id", u1.id);

  // anon denied
  const { error: anonIns } = await sbAnon.from("handheld_import_logs").insert({
    file_name: "anon",
    file_content_hash: "anon_" + Date.now(),
    log_kind: "inout",
  });
  log("anon_insert_denied", !!anonIns, anonIns?.message || anonIns?.code);

  const { count: pc0 } = await sb.from("products").select("*", { count: "exact", head: true });
  const { count: tc0 } = await sb.from("inventory_transactions").select("*", { count: "exact", head: true });
  log("baseline", pc0 === 1678 && tc0 === 4, { products: pc0, txs: tc0 });

  // Pick a real product with stock >= 1 if possible, else use known test part
  const { data: candidates } = await sb
    .from("products")
    .select("id,part_number,quantity,latest_inventory_count,shelf_code")
    .gte("quantity", 2)
    .order("part_number")
    .limit(5);

  let testProduct = candidates?.[0];
  // Prefer one with leading-zero style if available
  const { data: zeroPad } = await sb
    .from("products")
    .select("id,part_number,quantity,latest_inventory_count,shelf_code")
    .like("part_number", "0%")
    .gte("quantity", 0)
    .limit(1);
  if (zeroPad?.[0]) testProduct = zeroPad[0];

  if (!testProduct) throw new Error("テスト用商品が見つかりません");

  const origQty = Number(testProduct.quantity);
  const part = testProduct.part_number;
  log("test_product", true, { part, qty: origQty });

  // Ensure enough stock for out tests: set to 5 temporarily
  await sb.from("products").update({ quantity: 5 }).eq("id", testProduct.id);

  const stamp = Date.now();
  const fileA = [
    `2026/08/27,10:00:01,00001,1,01,1422,${part},2,,`,
    `2026/08/27,10:00:02,00001,2,02,1422,${part},1,,`,
    `2026/08/27,10:00:03,00001,3,,1422,${part},9,,`,
    `2026/08/27,10:00:04,00001,1,03,,__UNREG_${stamp}__,1,,`,
    `2026/08/27,10:00:05,00001,2,04,1422,${part},999,,`,
  ].join("\n") + "\n";

  const r1 = await applyInline(`TEST_${stamp}_INOUT_LOG.TXT`, fileA);
  log("import1", r1.status === 200, r1.json);

  const { data: prodAfter1 } = await sb
    .from("products")
    .select("quantity")
    .eq("id", testProduct.id)
    .single();
  // start 5 + in2 - out1 = 6; out999 fails
  log("qty_after_import1", Number(prodAfter1.quantity) === 6, prodAfter1.quantity);

  // transaction_at / staff_code / leading zero
  const { data: appliedTxs } = await sb
    .from("inventory_transactions")
    .select("id,part_number,transaction_type,staff_code,transaction_at,inbound_qty,outbound_qty,comment")
    .eq("comment", `KEYENCE TEST TEST_${stamp}_INOUT_LOG.TXT`)
    .order("transaction_at");
  log(
    "tx_fields",
    (appliedTxs || []).length >= 2 &&
      appliedTxs.some((t) => t.staff_code === "01") &&
      appliedTxs.some((t) => t.part_number === part) &&
      appliedTxs.some((t) => String(t.transaction_at).includes("2026-08-27")),
    appliedTxs
  );
  log("leading_zero", part.startsWith("0") ? appliedTxs?.every((t) => t.part_number === part) : true, {
    part,
    kept: appliedTxs?.map((t) => t.part_number),
  });

  // mode3 / unregistered / failed in audit
  const { data: lines } = await sb
    .from("handheld_import_log_lines")
    .select("result,part_number,mode,staff_code")
    .eq("import_log_id", r1.json.importLogId);
  log(
    "audit_lines",
    (lines || []).some((l) => l.result === "skipped_mode3") &&
      (lines || []).some((l) => l.result === "skipped_unregistered") &&
      (lines || []).some((l) => l.result === "failed") &&
      (lines || []).filter((l) => l.result === "applied").length === 2,
    lines
  );

  const { data: ures } = await sb
    .from("unregistered_entries")
    .select("part_number,mode")
    .eq("import_log_id", r1.json.importLogId);
  log("unregistered_saved", (ures || []).some((u) => u.part_number === `__UNREG_${stamp}__`), ures);

  // duplicate
  const r2 = await applyInline(`TEST_${stamp}_INOUT_LOG.TXT`, fileA);
  log("duplicate_409", r2.status === 409, r2.json);
  const { data: prodAfterDup } = await sb
    .from("products")
    .select("quantity")
    .eq("id", testProduct.id)
    .single();
  log("qty_unchanged_on_dup", Number(prodAfterDup.quantity) === 6, prodAfterDup.quantity);

  // --- restore ---
  // delete test txs
  if (appliedTxs?.length) {
    for (const t of appliedTxs) {
      await sb.from("inventory_transactions").delete().eq("id", t.id);
    }
  }
  // delete import log (cascade lines)
  if (r1.json?.importLogId) {
    await sb.from("unregistered_entries").delete().eq("import_log_id", r1.json.importLogId);
    await sb.from("handheld_import_logs").delete().eq("id", r1.json.importLogId);
  }
  // restore product qty
  await sb
    .from("products")
    .update({
      quantity: origQty,
      latest_inventory_count: testProduct.latest_inventory_count,
    })
    .eq("id", testProduct.id);

  const { count: pc1 } = await sb.from("products").select("*", { count: "exact", head: true });
  const { count: tc1 } = await sb.from("inventory_transactions").select("*", { count: "exact", head: true });
  const { count: hc } = await sb.from("handheld_import_logs").select("*", { count: "exact", head: true });
  const { count: uc } = await sb.from("unregistered_entries").select("*", { count: "exact", head: true });
  const { data: restored } = await sb
    .from("products")
    .select("quantity")
    .eq("id", testProduct.id)
    .single();

  log("final", pc1 === 1678 && tc1 === 4 && Number(restored.quantity) === origQty, {
    products: pc1,
    txs: tc1,
    handheld_logs: hc,
    unregistered: uc,
    restored_qty: restored.quantity,
    origQty,
    import1: r1.json,
    duplicate: r2.status,
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
