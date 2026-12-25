/**
 * BFF Route 共通ヘルパー（サーバー専用）
 *
 * - requireAppApiUser で認証・CSRF 確認 → 通った場合のみ service_role クライアントを返す
 * - クライアントからテーブル名・RPC 名は受け取らない（各 Route が固定で持つ）
 */
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

export type BffGuardOk = {
  ok: true;
  supabase: SupabaseClient;
  userId: string;
  request: Request;
};
export type BffGuardFail = { ok: false; response: NextResponse };

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function bffGuard(request: Request): Promise<BffGuardOk | BffGuardFail> {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth;
  if (!isSupabaseAdminConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "サーバー設定が完了していません。" },
        { status: 503 }
      ),
    };
  }
  return { ok: true, supabase: createSupabaseAdmin(), userId: auth.user.userId, request };
}

export function bffJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function bffError(
  message: string,
  status: number,
  extra?: Record<string, unknown>
): NextResponse {
  return NextResponse.json({ error: message, ...extra }, { status, headers: NO_STORE });
}

export type DbErrorLike = { message: string; code?: string };

/**
 * DB エラーをクライアントへ返す。
 * マイグレーション未適用（テーブル/関数なし）は 503 + code（クライアントは「未適用」として扱う）、
 * それ以外は 400。
 */
export function bffDbError(error: DbErrorLike, status = 400): NextResponse {
  const missing = isMissingDbObject(error);
  return bffError(error.message, missing ? 503 : status, {
    code: error.code,
    missing,
  });
}

/** テーブル / 関数 / 列が未作成（マイグレーション未適用）のエラーか */
export function isMissingDbObject(error: DbErrorLike): boolean {
  return (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.code === "PGRST200" ||
    error.message.includes("Could not find") ||
    error.message.includes("does not exist")
  );
}

export async function readJsonBody<T>(request: Request): Promise<T | null> {
  try {
    const parsed = (await request.json()) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function isYearMonth(value: unknown): value is string {
  return typeof value === "string" && YEAR_MONTH_RE.test(value);
}

/** LIKE / ILIKE 用エスケープ */
export function escapeIlikePattern(value: string): string {
  return value.replace(/[%_\\]/g, "\\$&");
}

export function clampInt(value: string | null, fallback: number, min: number, max: number): number {
  if (value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
