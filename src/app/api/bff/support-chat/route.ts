import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { requireUnlockedDevice, resolveAdmin, resolveScheduleDisplayDevice } from "@/lib/device-auth/api-guard";
import type { RegisteredDevice } from "@/lib/device-auth/types";
import { jstDateKey } from "@/lib/support-chat/time";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";

const PAGE = 40;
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
      isOperator: Boolean(opRow) && gate.actor.device.status === "active",
      canPost: !gate.actor.readOnly,
      canModerate: Boolean(admin),
      me,
    };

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
    return json(200, {
      ...base,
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
      if (!op) return json(403, { error: "SE対応の切替権限がありません。" });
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
      if (!op) return json(403, { error: "SE対応の切替権限がありません。" });
      const status = String(body.status ?? "");
      const id = String(body.id ?? "");
      if (!STATUSES.has(status) || !id) return json(400, { error: "状態を確認してください。" });
      const { error } = await supabase
        .from("support_chat_messages")
        .update({ request_status: status })
        .eq("id", id)
        .is("deleted_at", null);
      if (error) return json(500, { error: "状態を保存できませんでした。" });
      return json(200, { ok: true });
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
      } else {
        const { error } = await supabase.from("support_chat_reactions").insert({
          message_id: id,
          device_id: device.id,
          emoji,
        });
        if (error) return json(500, { error: "リアクションを保存できませんでした。" });
      }
      return json(200, { ok: true });
    }

    if (action === "delete") {
      const id = String(body.id ?? "");
      if (!id) return json(400, { error: "対象を確認してください。" });
      const { data: row } = await supabase
        .from("support_chat_messages")
        .select("sender_device_id")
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
      const { error } = await supabase.from("support_chat_messages").insert({
        body: text,
        image_path: imagePath || null,
        sender_device_id: device.id,
        sender_name: senderName,
        sender_line: device.external_line_number ?? "",
        shared_device: shared,
        quote_message_id: quoteId,
        request_status: asRequest ? "open" : null,
      });
      if (error && notReady(error)) return json(503, { error: "チャットの準備ができていません。", ready: false });
      if (error) return json(500, { error: "送信できませんでした。" });
      await supabase.from("support_chat_reads").upsert({
        device_id: device.id,
        last_read_at: new Date().toISOString(),
      });
      return json(200, { ok: true });
    }

    return json(400, { error: "操作を確認してください。" });
  } catch {
    return json(500, { error: "保存できませんでした。" });
  }
}
