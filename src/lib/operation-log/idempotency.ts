import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { isMissingDbObject } from "@/lib/bff/guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { actorScopeOf, readIdempotencyKey, resolveOperationActor } from "@/lib/operation-log/actor";
import { sanitizeAuditValue } from "@/lib/operation-log/sanitize";

type StoredResponse = {
  route: string;
  request_hash: string;
  state: string;
  response_status: number | null;
  response_body: unknown;
};

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

async function hashRequest(request: Request, route: string): Promise<string> {
  const clone = request.clone();
  const body = Buffer.from(await clone.arrayBuffer());
  return createHash("sha256")
    .update(request.method.toUpperCase())
    .update("\n")
    .update(route)
    .update("\n")
    .update(body)
    .digest("hex");
}

async function readStored(actorScope: string, key: string): Promise<StoredResponse | null> {
  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from("business_request_keys")
    .select("route,request_hash,state,response_status,response_body")
    .eq("actor_scope", actorScope)
    .eq("idempotency_key", key)
    .maybeSingle();
  if (error || !data) return null;
  return data as StoredResponse;
}

async function markUncertain(actorScope: string, key: string): Promise<void> {
  const supabase = createSupabaseAdmin();
  await supabase
    .from("business_request_keys")
    .update({
      state: "uncertain",
      updated_at: new Date().toISOString(),
    })
    .eq("actor_scope", actorScope)
    .eq("idempotency_key", key)
    .in("state", ["pending", "uncertain"]);
}

/**
 * 同じ端末・管理者の同じ Idempotency-Key 再送では、成功済みの業務結果を返す。
 * pending / uncertain は時間経過だけでは消さず、再実行しない。
 * キーが無い、または 065 未適用のときは従来どおり処理する。
 */
export async function withBusinessIdempotency(
  request: Request,
  route: string,
  run: () => Promise<Response>
): Promise<Response> {
  const key = readIdempotencyKey(request);
  if (!key || !isSupabaseAdminConfigured()) return run();

  const actor = await resolveOperationActor(request);
  const actorScope = actorScopeOf(actor);
  if (!actorScope) return run();

  const requestHash = await hashRequest(request, route);
  const supabase = createSupabaseAdmin();
  const inserted = await supabase.from("business_request_keys").insert({
    actor_scope: actorScope,
    idempotency_key: key,
    route,
    request_hash: requestHash,
    state: "pending",
  });

  if (inserted.error) {
    if (isMissingDbObject({ message: inserted.error.message ?? "", code: inserted.error.code })) {
      return run();
    }
    const stored = await readStored(actorScope, key);
    if (!stored) {
      return jsonError("同じ操作を処理中です。しばらくしてから確認してください。", 409);
    }
    if (stored.route !== route || stored.request_hash !== requestHash) {
      return jsonError("同じ操作キーで異なる内容は受け付けません。", 409);
    }
    if (stored.state === "done" && stored.response_status) {
      return NextResponse.json(stored.response_body ?? { ok: true }, {
        status: stored.response_status,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (stored.state === "uncertain") {
      return jsonError("この操作の成否を確認できません。管理者に確認してください。", 409);
    }
    return jsonError("同じ操作を処理中です。しばらくしてから確認してください。", 409);
  }

  try {
    const response = await run();
    if (response.ok) {
      let body: unknown = { ok: true };
      try {
        body = await response.clone().json();
      } catch {
        body = { ok: true };
      }
      const saved = await supabase
        .from("business_request_keys")
        .update({
          state: "done",
          response_status: response.status,
          response_body: sanitizeAuditValue(body),
          updated_at: new Date().toISOString(),
        })
        .eq("actor_scope", actorScope)
        .eq("idempotency_key", key);
      if (saved.error) {
        await markUncertain(actorScope, key);
      }
    } else if (response.status >= 500) {
      await markUncertain(actorScope, key);
    } else {
      await supabase
        .from("business_request_keys")
        .delete()
        .eq("actor_scope", actorScope)
        .eq("idempotency_key", key)
        .eq("state", "pending");
    }
    return response;
  } catch (error) {
    await markUncertain(actorScope, key);
    throw error;
  }
}
