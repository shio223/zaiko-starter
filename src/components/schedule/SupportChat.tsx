"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authedFetch } from "@/lib/api/authed-fetch";
import { compressChatImage } from "@/lib/support-chat/image";
import { formatChatDay, formatChatTime } from "@/lib/support-chat/time";

type Me = { deviceId: string; shared: boolean; name: string; line: string };
type ChatMessage = {
  id: string;
  body: string;
  image_path: string | null;
  sender_device_id: string;
  sender_name: string;
  sender_line: string;
  shared_device: boolean;
  quote_message_id: string | null;
  request_status: "open" | "doing" | "done" | null;
  created_at: string;
};
type Reaction = { message_id: string; device_id: string; emoji: string };
type ReadRow = { device_id: string; last_read_at: string };
type QuoteRow = { id: string; body: string; sender_name: string; deleted_at: string | null };

const EMOJIS = ["👍", "👀", "✅", "🙏"];
const STATUS_LABEL: Record<string, string> = { open: "未対応", doing: "対応中", done: "完了" };

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

export function SupportChatButton({ readOnly }: { readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (open) return;
    let stopped = false;
    let timer = 0;
    const tick = () => {
      window.clearTimeout(timer);
      if (stopped || document.visibilityState !== "visible") return;
      void authedFetch("/api/bff/support-chat?presence=1")
        .then(async (res) => {
          if (!res.ok) return;
          const body = await readJson<{ available?: boolean }>(res);
          if (!stopped) setAvailable(Boolean(body.available));
        })
        .catch(() => undefined)
        .then(() => {
          if (!stopped && document.visibilityState === "visible") {
            timer = window.setTimeout(tick, 30_000);
          }
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
      else window.clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisible);
    tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg border-2 border-slate-700 bg-white px-2 text-sm font-bold text-slate-900"
        aria-label="SEチャット"
      >
        <span
          aria-hidden="true"
          className={`inline-block h-2.5 w-2.5 rounded-full ${available ? "bg-green-500" : "bg-gray-400"}`}
        />
        SE
      </button>
      {open && (
        <SupportChatPanel
          readOnly={readOnly}
          onClose={() => setOpen(false)}
          onAvailable={setAvailable}
        />
      )}
    </>
  );
}

function SupportChatPanel({
  readOnly,
  onClose,
  onAvailable,
}: {
  readOnly: boolean;
  onClose: () => void;
  onAvailable: (available: boolean) => void;
}) {
  const [ready, setReady] = useState(true);
  const [me, setMe] = useState<Me | null>(null);
  const [isOperator, setIsOperator] = useState(false);
  const [canPost, setCanPost] = useState(!readOnly);
  const [canModerate, setCanModerate] = useState(false);
  const [available, setAvailable] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const [reads, setReads] = useState<ReadRow[]>([]);
  const [quotes, setQuotes] = useState<QuoteRow[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [quote, setQuote] = useState<ChatMessage | null>(null);
  const [asRequest, setAsRequest] = useState(false);
  const [senderName, setSenderName] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [image, setImage] = useState<Blob | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const markedRead = useRef(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);

  const applyPage = useCallback(
    (body: {
      ready?: boolean;
      available?: boolean;
      isOperator?: boolean;
      canPost?: boolean;
      canModerate?: boolean;
      me?: Me;
      messages?: ChatMessage[];
      reactions?: Reaction[];
      reads?: ReadRow[];
      quotes?: QuoteRow[];
    }, prepend: boolean) => {
      setReady(body.ready !== false);
      setAvailable(Boolean(body.available));
      onAvailable(Boolean(body.available));
      setIsOperator(Boolean(body.isOperator));
      setCanPost(Boolean(body.canPost));
      setCanModerate(Boolean(body.canModerate));
      if (body.me) setMe(body.me);
      const next = body.messages ?? [];
      setMessages((current) => (prepend ? [...next, ...current] : next));
      if (!prepend) {
        setReactions(body.reactions ?? []);
        setReads(body.reads ?? []);
        setQuotes(body.quotes ?? []);
        setOlderCursor(next.length >= 40 ? next[0]?.created_at ?? null : null);
      }
    },
    [onAvailable]
  );

  const loadLatest = useCallback(async () => {
    const res = await authedFetch("/api/bff/support-chat");
    if (!res.ok) {
      setError("チャットを表示できません。");
      return;
    }
    applyPage(await readJson(res), false);
  }, [applyPage]);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const tick = () => {
      window.clearTimeout(timer);
      if (stopped || document.visibilityState !== "visible") return;
      void loadLatest()
        .catch(() => {
          if (!stopped) setError("チャットを表示できません。");
        })
        .then(() => {
          if (!stopped && document.visibilityState === "visible") {
            timer = window.setTimeout(tick, 30_000);
          }
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
      else window.clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisible);
    tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadLatest]);

  useEffect(() => {
    if (!me || markedRead.current) return;
    markedRead.current = true;
    void authedFetch("/api/bff/support-chat", {
      method: "POST",
      body: JSON.stringify({ action: "read" }),
    }).catch(() => undefined);
  }, [me]);

  useEffect(() => {
    if (!me?.shared) return;
    void authedFetch("/api/bff/schedule-members")
      .then((res) => (res.ok ? res.json() : { data: [] }))
      .then((body: { data?: { name?: string }[] }) => {
        const list = (body.data ?? [])
          .map((row) => String(row.name ?? "").trim())
          .filter((name) => name.length > 0);
        setNames(list);
      })
      .catch(() => setNames([]));
  }, [me?.shared]);

  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages.length]);

  const quoteMap = useMemo(() => {
    const map = new Map<string, QuoteRow>();
    quotes.forEach((row) => map.set(row.id, row));
    return map;
  }, [quotes]);

  const send = async () => {
    if (!canPost || busy) return;
    if (me?.shared && !senderName.trim()) {
      setError("送信者を選択してください。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let imagePath = "";
      if (image) {
        const compressed = await compressChatImage(image);
        const form = new FormData();
        form.append("file", compressed, "chat.jpg");
        const uploaded = await authedFetch("/api/bff/support-chat/image", {
          method: "POST",
          body: form,
        });
        const uploadedBody = await readJson<{ path?: string; error?: string }>(uploaded);
        if (!uploaded.ok || !uploadedBody.path) {
          setError(uploadedBody.error || "画像を送信できません。");
          setBusy(false);
          return;
        }
        imagePath = uploadedBody.path;
      }
      const res = await authedFetch("/api/bff/support-chat", {
        method: "POST",
        body: JSON.stringify({
          action: "message",
          body: text,
          imagePath,
          senderName,
          quoteId: quote?.id ?? null,
          asRequest,
        }),
      });
      const result = await readJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(result.error || "送信できません。");
        setBusy(false);
        return;
      }
      setText("");
      setImage(null);
      setQuote(null);
      setAsRequest(false);
      await loadLatest();
    } catch (err) {
      setError(err instanceof Error ? err.message : "送信できません。");
    }
    setBusy(false);
  };

  const pickImage = (file: File | null) => {
    if (!file) return;
    if (!file.type || file.type.indexOf("image/") !== 0) {
      setError("画像ファイルを選んでください。");
      return;
    }
    setImage(file);
  };

  const dayBreaks = new Set<string>();

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/40 sm:items-center sm:p-4">
      <div className="flex h-full w-full max-w-lg flex-col bg-[#7494c0] sm:h-[80vh] sm:rounded-2xl sm:shadow-xl">
        <div className="flex items-center justify-between gap-2 bg-[#0A2342] px-3 py-2 text-white">
          <div>
            <p className="text-lg font-bold">SEオープンチャット</p>
            <p className="text-xs">{available ? "対応可能" : "不在（送信はできます）"}</p>
          </div>
          <div className="flex items-center gap-2">
            {isOperator && (
              <button
                type="button"
                onClick={() => {
                  void authedFetch("/api/bff/support-chat", {
                    method: "POST",
                    body: JSON.stringify({ action: "presence", available: !available }),
                  }).then(() => loadLatest());
                }}
                className={`min-h-10 rounded-lg px-3 text-sm font-bold ${
                  available ? "bg-green-500 text-white" : "bg-gray-400 text-white"
                }`}
              >
                {available ? "対応ON" : "対応OFF"}
              </button>
            )}
            <button type="button" onClick={onClose} className="min-h-10 rounded-lg bg-white px-3 text-sm font-bold text-slate-900">
              閉じる
            </button>
          </div>
        </div>
        {!ready && (
          <p className="bg-amber-100 px-3 py-2 text-sm font-bold text-amber-950">
            チャットの準備ができていません。データベースの準備後に使えます。
          </p>
        )}
        {error && <p className="bg-red-100 px-3 py-2 text-sm font-bold text-red-800">{error}</p>}
        <div ref={listRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
          {olderCursor && (
            <button
              type="button"
              className="mx-auto block rounded-full bg-white/80 px-3 py-1 text-xs font-bold"
              onClick={() => {
                void authedFetch(`/api/bff/support-chat?before=${encodeURIComponent(olderCursor)}`)
                  .then((res) => res.json())
                  .then((body: { messages?: ChatMessage[] }) => {
                    const older = body.messages ?? [];
                    setMessages((current) => [...older, ...current]);
                    setOlderCursor(older.length >= 40 ? older[0]?.created_at ?? null : null);
                  })
                  .catch(() => setError("過去の投稿を取得できません。"));
              }}
            >
              以前の投稿
            </button>
          )}
          {messages.map((message) => {
            const mine = message.sender_device_id === me?.deviceId;
            const day = formatChatDay(message.created_at);
            const showDay = !dayBreaks.has(day);
            if (showDay) dayBreaks.add(day);
            const quoted = message.quote_message_id ? quoteMap.get(message.quote_message_id) : undefined;
            const reactionCounts = EMOJIS.map((emoji) => ({
              emoji,
              count: reactions.filter((row) => row.message_id === message.id && row.emoji === emoji).length,
              mine: reactions.some(
                (row) => row.message_id === message.id && row.emoji === emoji && row.device_id === me?.deviceId
              ),
            })).filter((row) => row.count > 0 || row.mine);
            const readCount = reads.filter(
              (row) => row.device_id !== message.sender_device_id && row.last_read_at >= message.created_at
            ).length;
            return (
              <div key={message.id}>
                {showDay && (
                  <p className="my-2 text-center text-xs font-bold text-white">
                    <span className="rounded-full bg-black/30 px-2 py-0.5">{day}</span>
                  </p>
                )}
                <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${mine ? "bg-[#95ec69]" : "bg-white"}`}>
                    <p className="text-xs font-bold text-slate-700">
                      {message.sender_name}
                      {message.sender_line ? `（内線${message.sender_line}）` : ""}
                      {message.shared_device ? " ・共用端末" : ""}
                    </p>
                    {quoted && (
                      <p className="my-1 rounded bg-black/5 px-2 py-1 text-xs text-slate-600">
                        {quoted.deleted_at ? "引用元は削除されました" : `${quoted.sender_name}: ${quoted.body}`}
                      </p>
                    )}
                    {message.body && <p className="whitespace-pre-wrap break-words">{message.body}</p>}
                    {message.image_path && (
                      <button type="button" onClick={() => setZoom(message.image_path)} className="mt-1 block">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/api/bff/support-chat/image?path=${encodeURIComponent(message.image_path)}`}
                          alt="送信画像"
                          className="max-h-40 max-w-full rounded"
                        />
                      </button>
                    )}
                    {message.request_status && (
                      <p className="mt-1 text-xs font-bold">修正依頼: {STATUS_LABEL[message.request_status] ?? message.request_status}</p>
                    )}
                    <p className="mt-1 text-right text-[11px] text-slate-600">
                      {formatChatTime(message.created_at)}
                      {readCount > 0 ? ` 既読${readCount}` : ""}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {reactionCounts.map((row) => (
                        <span key={row.emoji} className="rounded-full bg-black/5 px-1 text-xs">
                          {row.emoji}
                          {row.count}
                        </span>
                      ))}
                      {canPost &&
                        EMOJIS.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            className="rounded bg-black/5 px-1 text-xs"
                            onClick={() => {
                              void authedFetch("/api/bff/support-chat", {
                                method: "POST",
                                body: JSON.stringify({ action: "react", id: message.id, emoji }),
                              }).then(() => loadLatest());
                            }}
                          >
                            {emoji}
                          </button>
                        ))}
                      {canPost && (
                        <button type="button" className="text-xs font-bold text-slate-700" onClick={() => setQuote(message)}>
                          引用
                        </button>
                      )}
                      {(mine || canModerate) && canPost && (
                        <button
                          type="button"
                          className="text-xs font-bold text-red-700"
                          onClick={() => {
                            if (!window.confirm("この投稿を削除しますか？")) return;
                            void authedFetch("/api/bff/support-chat", {
                              method: "POST",
                              body: JSON.stringify({ action: "delete", id: message.id }),
                            }).then(() => loadLatest());
                          }}
                        >
                          削除
                        </button>
                      )}
                    </div>
                    {isOperator && message.request_status && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(["open", "doing", "done"] as const).map((status) => (
                          <button
                            key={status}
                            type="button"
                            className="rounded border border-slate-400 bg-white px-1 text-[11px] font-bold"
                            onClick={() => {
                              void authedFetch("/api/bff/support-chat", {
                                method: "POST",
                                body: JSON.stringify({ action: "status", id: message.id, status }),
                              }).then(() => loadLatest());
                            }}
                          >
                            {STATUS_LABEL[status]}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="bg-white px-3 py-2">
          {quote && (
            <p className="mb-1 flex items-center justify-between text-xs text-slate-600">
              <span className="truncate">引用: {quote.sender_name} {quote.body}</span>
              <button type="button" onClick={() => setQuote(null)} className="font-bold">
                解除
              </button>
            </p>
          )}
          {me?.shared && canPost && (
            <label className="mb-1 block text-xs font-bold text-slate-700">
              送信者（共用端末）
              <select
                value={senderName}
                onChange={(event) => setSenderName(event.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2 py-2 text-sm"
              >
                <option value="">選択してください</option>
                {names.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!canPost && <p className="mb-1 text-xs font-bold text-slate-600">閲覧専用のため投稿できません。</p>}
          <textarea
            value={text}
            disabled={!canPost}
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              const items = event.clipboardData && event.clipboardData.files;
              if (!items || items.length === 0) return;
              const file = items[0];
              if (file && file.type.indexOf("image/") === 0) {
                event.preventDefault();
                pickImage(file);
              }
            }}
            rows={2}
            placeholder="メッセージ"
            className="w-full resize-none rounded border border-slate-300 px-2 py-2 text-sm"
          />
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button type="button" disabled={!canPost} className="text-xs font-bold" onClick={() => fileRef.current?.click()}>
              画像
            </button>
            <button type="button" disabled={!canPost} className="text-xs font-bold" onClick={() => cameraRef.current?.click()}>
              カメラ
            </button>
            <label className="flex items-center gap-1 text-xs font-bold">
              <input
                type="checkbox"
                checked={asRequest}
                disabled={!canPost}
                onChange={(event) => setAsRequest(event.target.checked)}
              />
              修正依頼
            </label>
            {image && <span className="text-xs">画像あり</span>}
            <button
              type="button"
              disabled={!canPost || busy}
              onClick={() => void send()}
              className="ml-auto min-h-10 rounded-full bg-[#06c755] px-4 text-sm font-bold text-white disabled:opacity-50"
            >
              送信
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              pickImage(event.target.files && event.target.files[0] ? event.target.files[0] : null);
              event.target.value = "";
            }}
          />
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(event) => {
              pickImage(event.target.files && event.target.files[0] ? event.target.files[0] : null);
              event.target.value = "";
            }}
          />
        </div>
      </div>
      {zoom && (
        <button
          type="button"
          className="absolute inset-0 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setZoom(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/bff/support-chat/image?path=${encodeURIComponent(zoom)}`}
            alt="拡大画像"
            className="max-h-full max-w-full"
          />
        </button>
      )}
    </div>
  );
}
