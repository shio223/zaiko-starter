/**
 * 本番カットオーバー用の接続確認。隔離DB・blau・想定外URLでは動かない。
 * 秘密情報はログへ出さない。
 */
export const PRODUCTION_PROJECT_REF = "qpnbgxglazsrovsgemqi";
export const PRODUCTION_APP = "zaiko-starter";
export const PRODUCTION_URL = "https://zaiko-starter.vercel.app";

const TEST_MARKERS = ["最終確認", "OLD-PATH", "確認用", "ロック確認", "閲覧確認", "最終確認UI"];

export function argFlag(name) {
  return process.argv.includes(name);
}

export function requireProductionTarget() {
  const target = (process.env.ZAIKO_CUTOVER_TARGET || "").trim();
  if (target !== PRODUCTION_APP) {
    throw new Error("ZAIKO_CUTOVER_TARGET=zaiko-starter が必要です。");
  }
}

export function productionSupabaseUrl() {
  const url = (process.env.ZAIKO_PRODUCTION_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  if (!url) throw new Error("本番 Supabase URL がありません。");
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("本番 Supabase URL の形式が不正です。");
  }
  const host = parsed.hostname;
  if (host === "127.0.0.1" || host === "localhost") {
    throw new Error("隔離DBへは本番スクリプトから接続しません。");
  }
  if (url.includes("zaiko-starter-blau")) {
    throw new Error("zaiko-starter-blau は対象外です。");
  }
  if (!host.includes(PRODUCTION_PROJECT_REF) || !host.endsWith(".supabase.co")) {
    throw new Error("本番対象は zaiko-starter の Supabase だけです。");
  }
  return url.replace(/\/$/, "");
}

export function productionServiceRoleKey() {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY がありません。");
  return key;
}

export function requireExecuteConfirm() {
  if (!argFlag("--execute")) return false;
  if (!argFlag("--confirm-zaiko-starter")) {
    throw new Error("本番書き込みには --execute --confirm-zaiko-starter が必要です。");
  }
  if ((process.env.ZAIKO_PRODUCTION_CUTOVER || "").trim() !== "1") {
    throw new Error("本番書き込みには ZAIKO_PRODUCTION_CUTOVER=1 が必要です。");
  }
  return true;
}

export function looksLikeTestLabel(value) {
  const text = String(value ?? "");
  if (!text) return false;
  if (text.startsWith("ISO")) return true;
  return TEST_MARKERS.some((marker) => text.includes(marker));
}

export async function fetchAllRows(makeQuery, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const result = await makeQuery().range(from, from + pageSize - 1);
    if (result.error) throw new Error(result.error.message);
    const chunk = result.data ?? [];
    rows.push(...chunk);
    if (chunk.length < pageSize) break;
  }
  return rows;
}

export function assertNoTestRows(rows, fields) {
  const hits = [];
  for (const row of rows) {
    for (const field of fields) {
      if (looksLikeTestLabel(row[field])) {
        hits.push({ field, value: row[field] });
        break;
      }
    }
  }
  if (hits.length) {
    throw new Error(`本番にテストデータらしき行があります: ${hits.length}件。移行を中止します。`);
  }
}
