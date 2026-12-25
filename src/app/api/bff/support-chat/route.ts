import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { requireUnlockedDevice, resolveAdmin, resolveScheduleDisplayDevice } from "@/lib/device-auth/api-guard";
import type { RegisteredDevice } from "@/lib/device-auth/types";
import { supportChatOperatorAllowed } from "@/lib/smartpass/manual-permission";
import { jstDateKey } from "@/lib/support-chat/time";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { summarizeChatBody } from "@/lib/operation-log/sanitize";

const PAGE = 30;
const EMOJIS = new Set(["👍", "👀", "✅", "🙏"]);
const STATUSES = new Set(["open", "doing", "done"]);

type Actor = { device: RegisteredDevice; readOnly: boolean };

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function notReady(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /does not exist|schema cache|support-chat/i.test(message)
  );
}

async function actor(request: Request): Promise<{ ok: true; actor: Actor } | { ok: false; response: NextResponse }> {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth;
  const display = await resolveScheduleDisplayDevice(request);
  if (display) return { ok: true, actor: { device: display, readOnly: true } };
  const unlocked = await requireUnlockedDevice(request);
  if (!unlocked.ok) return unlocked;
  if (unlocked.auth.kind !== "device") {
    return { ok: false, response: json(403, { error: "端末登録が必要です。" }) };
  }
  return { ok: true, actor: { device: unlocked.auth.device, readOnly: false } };
}

function isStamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T[\d:.+-]+$/.test(value);
}

type ChatDb = ReturnType<typeof createSupabaseAdmin>;

const MESSAGE_SELECT =
  "id,body,image_path,sender_device_id,sender_name,sender_line,shared_device,quote_message_id,request_status,created_at";

/** 対応状況が付いている投稿を、件数上限で落とさず読む。 */
async function loadStatusRows(
  supabase: ChatDb
): Promise<{ id: string; request_status: string | null }[]> {
  const pageSize = 1000;
  const rows: { id: string; request_status: string | null }[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("support_chat_messages")
      .select("id,request_status")
      .is("deleted_at", null)
      .not("request_status", "is", null)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    for (const row of page) {
      rows.push({
        id: String(row.id),
        request_status: (row.request_status as string | null) ?? null,
      });
    }
    if (page.length < pageSize) break;
  }
  return rows;
}

/** 本文を読まずに変化の有無だけ見る。 */
async function chatSignature(supabase: ChatDb): Promise<{
  sig: string;
  recent: { id: string }[];
  requests: { id: string; request_status: string | null }[];
}> {
  const [latestRes, deletedRes, reactionRes, recentRes, reactionCountRes, readRes, requests] = await Promise.all([
    supabase
      .from("support_chat_messages")
      .select("created_at")
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("support_chat_messages")
      .select("deleted_at")
      .not("deleted_at", "is", null)
      .order("deleted_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("support_chat_reactions")
      .select("created_at")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("support_chat_messages")
      .select("id,request_status")
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(PAGE),
    supabase.from("support_chat_reactions").select("message_id", { count: "exact", head: true }),
    supabase
      .from("support_chat_reads")
      .select("last_read_at")
      .order("last_read_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    loadStatusRows(supabase),
  ]);
  const recent = (recentRes.data ?? []).map((row) => ({ id: String(row.id) }));
  const sig = [
    latestRes.data?.created_at ?? "",
    deletedRes.data?.deleted_at ?? "",
    reactionRes.data?.created_at ?? "",
    String(reactionCountRes.count ?? 0),
    readRes.data?.last_read_at ?? "",
    requests.map((row) => `${row.id}:${row.request_status ?? ""}`).join(","),
  ].join("|");
  return { sig, recent, requests };
}

/** 印が変わったときだけ、新しい投稿と直近の状態を返す。 */
async function loadChanges(
  supabase: ChatDb,
  after: string,
  recent: { id: string }[],
  requests: { id: string; request_status: string | null }[]
) {
  const createdRes = after
    ? await supabase
        .from("support_chat_messages")
        .select(MESSAGE_SELECT)
        .is("deleted_at", null)
        .gt("created_at", after)
        .order("created_at", { ascending: true })
        .limit(PAGE)
    : await supabase
        .from("support_chat_messages")
        .select(MESSAGE_SELECT)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(PAGE);
  const messages = after ? createdRes.data ?? [] : [...(createdRes.data ?? [])].reverse();
  const { data: removed } = after
    ? await supabase
        .from("support_chat_messages")
        .select("id")
        .not("deleted_at", "is", null)
        .gt("deleted_at", after)
        .limit(PAGE)
    : { data: [] };
  const reactionIds = [...new Set([...recent.map((row) => row.id), ...messages.map((row) => String(row.id))])];
  const ids = reactionIds;
  const { data: reactions } = ids.length
    ? await supabase.from("support_chat_reactions").select("message_id,device_id,emoji").in("message_id", ids)
    : { data: [] };
  const quoteIds = messages
    .map((row) => row.quote_message_id)
    .filter((id): id is string => typeof id === "string");
  const { data: quotes } = quoteIds.length
    ? await supabase.from("support_chat_messages").select("id,body,sender_name,deleted_at").in("id", quoteIds)
    : { data: [] };
  const { data: reads } = await supabase.from("support_chat_reads").select("device_id,last_read_at");
  return {
    messages,
    removedIds: (removed ?? []).map((row) => String(row.id)),
    patches: requests,
    statusSnapshot: true,
    reactionIds,
    reactions: reactions ?? [],
    quotes: quotes ?? [],
    reads: reads ?? [],
  };
}

async function presence(supabase: ReturnType<typeof createSupabaseAdmin>) {
  const { data, error } = await supabase
    .from("support_chat_presence")
    .select("available,updated_at")
    .eq("id", 1)
    .maybeSingle();
  if (error) {
    if (notReady(error)) return { ready: false as const };
    throw new Error(error.message);
  }
  let available = Boolean(data?.available);
  const updatedAt = String(data?.updated_at ?? "");
  if (available && updatedAt && jstDateKey(updatedAt) !== jstDateKey(new Date())) {
    available = false;
    await supabase
      .from("support_chat_presence")
      .update({ available: false, updated_at: new Date().toISOString() })
      .eq("id", 1);
  }
  return { ready: true as const, available };
}

export async function GET(request: Request) {
  const gate = await actor(request);
  if (!gate.ok) return gate.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });
  const supabase = createSupabaseAdmin();
  const url = new URL(request.url);
  const before = url.searchParams.get("before");

  try {
    const light = await presence(supabase);
    if (url.searchParams.get("presence") === "1") {
      return json(200, {
        ready: light.ready,
        available: light.ready ? light.available : false,
      });
    }
    if (!light.ready) {
      return json(200, { ready: false, available: false, isOperator: false, canPost: false });
    }
    const { data: opRow, error: opError } = await supabase
      .from("support_chat_operators")
      .select("device_id")
      .eq("device_id", gate.actor.device.id)
      .maybeSingle();
    if (opError && notReady(opError)) {
      return json(200, { ready: false, available: false, isOperator: false, canPost: false });
    }
    const admin = await resolveAdmin(request);
    const me = {
      deviceId: gate.actor.device.id,
      shared: gate.actor.device.ownership_type === "shared",
      name: gate.actor.device.registered_display_name?.trim() || "",
      line: gate.actor.device.external_line_number ?? "",
    };
    const base = {
      ready: true,
      available: light.available,
      isOperator: supportChatOperatorAllowed({
        operator: Boolean(opRow),
        status: gate.actor.device.status,
        accessMode: gate.actor.device.access_mode ?? "standard",
        admin: Boolean(admin),
      }),
      canPost: !gate.actor.readOnly,
      canModerate: Boolean(admin),
      me,
    };

    const afterRaw = url.searchParams.get("after");
    const knownSig = url.searchParams.get("sig");
    if (knownSig !== null) {
      const stamp = await chatSignature(supabase);
      if (knownSig === stamp.sig) {
        return json(200, { ...base, unchanged: true, sig: stamp.sig });
      }
      const after = afterRaw && isStamp(afterRaw) ? afterRaw : "";
      const changes = await loadChanges(supabase, after, stamp.recent, stamp.requests);
      return json(200, { ...base, unchanged: false, sig: stamp.sig, ...changes });
    }

    let query = supabase
      .from("support_chat_messages")
      .select(
        "id,body,image_path,sender_device_id,sender_name,sender_line,shared_device,quote_message_id,request_status,created_at"
      )
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(PAGE);
    if (before) query = query.lt("created_at", before);
    const { data: rows, error } = await query;
    if (error) {
      if (notReady(error)) return json(200, { ...base, ready: false, messages: [] });
      return json(500, { error: "チャットを取得できませんでした。" });
    }
    const messages = [...(rows ?? [])].reverse();
    const ids = messages.map((row) => String(row.id));
    const { data: reactions } = ids.length
      ? await supabase
          .from("support_chat_reactions")
          .select("message_id,device_id,emoji")
          .in("message_id", ids)
      : { data: [] };
    const { data: reads } = await supabase.from("support_chat_reads").select("device_id,last_read_at");
    const quotes = messages
      .map((row) => row.quote_message_id)
      .filter((id): id is string => typeof id === "string");
    const { data: quoted } = quotes.length
      ? await supabase
          .from("support_chat_messages")
          .select("id,body,sender_name,deleted_at")
          .in("id", quotes)
      : { data: [] };
    const stamp = await chatSignature(supabase);
    return json(200, {
      ...base,
      unchanged: false,
      sig: stamp.sig,
      messages,
      reactions: reactions ?? [],
      reads: reads ?? [],
      quotes: quoted ?? [],
    });
  } catch {
    return json(500, { error: "チャットを取得できませんでした。" });
  }
}

export async function POST(request: Request) {
  const gate = await actor(request);
  if (!gate.ok) return gate.response;
  if (!isSupabaseAdminConfigured()) return json(503, { error: "サーバー設定が完了していません。" });

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json(400, { error: "リクエスト形式が不正です。" });
  }
  const action = String(body.action ?? "");
  if (gate.actor.readOnly && action !== "read") {
    return json(403, { error: "閲覧専用端末は投稿できません。" });
  }
  const supabase = createSupabaseAdmin();
  const device = gate.actor.device;

  try {
    if (action === "read") {
      const { error } = await supabase.from("support_chat_reads").upsert({
        device_id: device.id,
        last_read_at: new Date().toISOString(),
      });
      if (error && notReady(error)) return json(503, { error: "チャットの準備ができていません。", ready: false });
      if (error) return json(500, { error: "既読を保存できませんでした。" });
      return json(200, { ok: true });
    }

    if (action === "presence") {
      const { data: op } = await supabase
        .from("support_chat_operators")
        .select("device_id")
        .eq("device_id", device.id)
        .maybeSingle();
      const admin = await resolveAdmin(request);
      if (
        !supportChatOperatorAllowed({
          operator: Boolean(op),
          status: device.status,
          accessMode: device.access_mode ?? "standard",
          admin: Boolean(admin),
        })
      ) {
        return json(403, { error: "SE対応の切替権限がありません。" });
      }
      const available = body.available === true;
      const { error } = await supabase
        .from("support_chat_presence")
        .update({
          available,
          updated_at: new Date().toISOString(),
          updated_by: device.id,
        })
        .eq("id", 1);
      if (error && notReady(error)) return json(503, { error: "チャットの準備ができていません。", ready: false });
      if (error) return json(500, { error: "対応状況を保存できませんでした。" });
      return json(200, { ok: true, available });
    }

    if (action === "status") {
      const { data: op } = await supabase
        .from("support_chat_operators")
        .select("device_id")
        .eq("device_id", device.id)
        .maybeSingle();
      const admin = await resolveAdmin(request);
      if (
        !supportChatOperatorAllowed({
          operator: Boolean(op),
          status: device.status,
          accessMode: device.access_mode ?? "standard",
          admin: Boolean(admin),
        })
      ) {
        return json(403, { error: "SE対応の切替権限がありません。" });
      }
      const id = String(body.id ?? "");
      const status = body.status === null || body.status === "" ? null : String(body.status ?? "");
      if (!id || (status !== null && !STATUSES.has(status))) {
        return json(400, { error: "状態を確認してください。" });
      }
      const { data: row } = await supabase
        .from("support_chat_messages")
        .select("id,request_status")
        .eq("id", id)
        .is("deleted_at", null)
        .maybeSingle();
      if (!row) return json(404, { error: "投稿が見つかりません。" });
      const beforeStatus = (row as { request_status?: string | null }).request_status ?? null;
      const { error } = await supabase
        .from("support_chat_messages")
        .update({ request_status: status })
        .eq("id", id)
        .is("deleted_at", null);
      if (error) return json(500, { error: "状態を保存できませんでした。" });
      await auditWrite(request, {
        feature: "support_chat",
        action: "update",
        targetId: id,
        targetName: "対応状況",
        before: { request_status: beforeStatus },
        after: { request_status: status },
        summary: "チャットの対応状況を変更",
      });
      return json(200, { ok: true, id, request_status: status });
    }

    if (action === "react") {
      const emoji = String(body.emoji ?? "");
      const id = String(body.id ?? "");
      if (!EMOJIS.has(emoji) || !id) return json(400, { error: "リアクションを確認してください。" });
      const { data: existing } = await supabase
        .from("support_chat_reactions")
        .select("emoji")
        .eq("message_id", id)
        .eq("device_id", device.id)
        .eq("emoji", emoji)
        .maybeSingle();
      if (existing) {
        await supabase
          .from("support_chat_reactions")
          .delete()
          .eq("message_id", id)
          .eq("device_id", device.id)
          .eq("emoji", emoji);
        await auditWrite(request, {
          feature: "support_chat",
          action: "delete",
          targetId: id,
          targetName: emoji,
          before: { emoji },
          after: null,
          summary: "リアクションを外す",
        });
      } else {
        const { error } = await supabase.from("support_chat_reactions").insert({
          message_id: id,
          device_id: device.id,
          emoji,
        });
        if (error) return json(500, { error: "リアクションを保存できませんでした。" });
        await auditWrite(request, {
          feature: "support_chat",
          action: "create",
          targetId: id,
          targetName: emoji,
          before: null,
          after: { emoji },
          summary: "リアクションを付ける",
        });
      }
      return json(200, { ok: true });
    }

    if (action === "delete") {
      const id = String(body.id ?? "");
      if (!id) return json(400, { error: "対象を確認してください。" });
      const { data: row } = await supabase
        .from("support_chat_messages")
        .select("sender_device_id,body,image_path,deleted_at")
        .eq("id", id)
        .maybeSingle();
      if (!row) return json(404, { error: "投稿が見つかりません。" });
      const admin = await resolveAdmin(request);
      if (String(row.sender_device_id) !== device.id && !admin) {
        return json(403, { error: "この投稿は削除できません。" });
      }
      const { error } = await supabase
        .from("support_chat_messages")
        .update({ deleted_at: new Date().toISOString(), body: "", image_path: null })
        .eq("id", id);
      if (error) return json(500, { error: "削除できませんでした。" });
      await auditWrite(request, {
        feature: "support_chat",
        action: "delete",
        targetId: id,
        targetName: "チャット投稿",
        before: {
          ...summarizeChatBody(String((row as { body?: string }).body ?? "")),
          has_image: Boolean((row as { image_path?: string | null }).image_path),
        },
        after: { deleted: true },
        summary: "チャット投稿を削除",
      });
      return json(200, { ok: true });
    }

    if (action === "message") {
      const text = String(body.body ?? "").trim().slice(0, 2000);
      const imagePath = typeof body.imagePath === "string" ? body.imagePath : "";
      if (!text && !imagePath) return json(400, { error: "文章または画像を入力してください。" });
      if (imagePath && !/^[0-9a-f-]{36}\.jpg$/i.test(imagePath)) {
        return json(400, { error: "画像を確認してください。" });
      }
      const shared = device.ownership_type === "shared";
      const senderName = shared
        ? String(body.senderName ?? "").trim().slice(0, 40)
        : device.registered_display_name?.trim() || "氏名未登録";
      if (shared && !senderName) return json(400, { error: "送信者を選択してください。" });
      const asRequest = body.asRequest === true;
      const quoteId = typeof body.quoteId === "string" && body.quoteId ? body.quoteId : null;
      const { data: created, error } = await supabase
        .from("support_chat_messages")
        .insert({
          body: text,
          image_path: imagePath || null,
          sender_device_id: device.id,
          sender_name: senderName,
          sender_line: device.external_line_number ?? "",
          shared_device: shared,
          quote_message_id: quoteId,
          request_status: asRequest ? "open" : null,
        })
        .select(
          "id,body,image_path,sender_device_id,sender_name,sender_line,shared_device,quote_message_id,request_status,created_at"
        )
        .single();
      if (error && notReady(error)) return json(503, { error: "チャットの準備ができていません。", ready: false });
      if (error || !created) return json(500, { error: "送信できませんでした。" });
      await supabase.from("support_chat_reads").upsert({
        device_id: device.id,
        last_read_at: new Date().toISOString(),
      });
      await auditWrite(request, {
        feature: "support_chat",
        action: "create",
        targetId: String(created.id),
        targetName: asRequest ? "依頼" : "チャット投稿",
        before: null,
        after: {
          ...summarizeChatBody(text),
          has_image: Boolean(imagePath),
          as_request: asRequest,
        },
        summary: asRequest ? "依頼を投稿" : "チャットを投稿",
      });
      return json(200, { ok: true, message: created });
    }

    return json(400, { error: "操作を確認してください。" });
  } catch {
    return json(500, { error: "保存できませんでした。" });
  }
}
