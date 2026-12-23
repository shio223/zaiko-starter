"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { authedFetch } from "@/lib/api/authed-fetch";
import { compressChatImage } from "@/lib/support-chat/image";
import { mergeChatMessages, mergeReactions, sameReads } from "@/lib/support-chat/merge";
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
const PAGE = 30;
const POLL_MS = 3_000;
const PRESENCE_POLL_MS = 30_000;
const STATUS_LABEL: Record<"open" | "doing" | "done", string> = {
  open: "未対応",
  doing: "対応中",
  done: "対応完了",
};
const STATUS_TONE: Record<"open" | "doing" | "done", { on: string; off: string; label: string }> = {
  open: {
    on: "border-red-700 bg-red-600 text-white",
    off: "border-red-600 bg-white text-red-700",
    label: "border-red-700 bg-red-600 text-white",
  },
  doing: {
    on: "border-orange-600 bg-orange-500 text-white",
    off: "border-orange-500 bg-white text-orange-800",
    label: "border-orange-600 bg-orange-500 text-white",
  },
  done: {
    on: "border-green-700 bg-green-600 text-white",
    off: "border-green-700 bg-white text-green-800",
    label: "border-green-700 bg-green-600 text-white",
  },
};

function ChatSpinner({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
    />
  );
}

const ChatPhoto = memo(function ChatPhoto({ path, onOpen }: { path: string; onOpen: (path: string) => void }) {
  return (
    <button type="button" onClick={() => onOpen(path)} className="mt-1 block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/bff/support-chat/image?path=${encodeURIComponent(path)}`}
        alt="送信画像"
        loading="lazy"
        decoding="async"
        className="max-h-40 max-w-full rounded"
      />
    </button>
  );
});

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

export function SupportChatButton({ readOnly }: { readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(false);
  const presenceGen = useRef(0);

  useEffect(() => {
    if (open) return;
    let stopped = false;
    let timer = 0;
    let latest = 0;
    let running = false;
    let rerun = false;

    const loadPresence = async () => {
      if (running) {
        rerun = true;
        return;
      }
      running = true;
      try {
        do {
          rerun = false;
          const id = ++latest;
          const gen = presenceGen.current;
          try {
            const res = await authedFetch("/api/bff/support-chat?presence=1");
            if (!res.ok || stopped || id !== latest || gen !== presenceGen.current) continue;
            const body = (await res.json()) as { available?: boolean };
            if (stopped || id !== latest || gen !== presenceGen.current) continue;
            if (typeof body.available === "boolean") setAvailable(body.available);
          } catch {
            // 直前の色を残す。投稿や画像は取らない。
          }
        } while (rerun && !stopped);
      } finally {
        running = false;
      }
    };

    const arm = () => {
      window.clearTimeout(timer);
      if (stopped || document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => {
        void loadPresence().finally(() => {
          if (!stopped && document.visibilityState === "visible") arm();
        });
      }, PRESENCE_POLL_MS);
    };

    const onVisible = () => {
      if (document.visibilityState !== "visible") {
        window.clearTimeout(timer);
        return;
      }
      void loadPresence().finally(() => {
        if (!stopped && document.visibilityState === "visible") arm();
      });
    };

    document.addEventListener("visibilitychange", onVisible);
    void loadPresence().finally(() => {
      if (!stopped && document.visibilityState === "visible") arm();
    });
    return () => {
      stopped = true;
      latest += 1;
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
      {open && typeof document !== "undefined"
        ? createPortal(
            <SupportChatPanel
              readOnly={readOnly}
              initialAvailable={available}
              presenceGen={presenceGen}
              onClose={() => setOpen(false)}
              onAvailable={setAvailable}
            />,
            document.body
          )
        : null}
    </>
  );
}

function SupportChatPanel({
  readOnly,
  initialAvailable,
  presenceGen,
  onClose,
  onAvailable,
}: {
  readOnly: boolean;
  initialAvailable: boolean;
  presenceGen: { current: number };
  onClose: () => void;
  onAvailable: (available: boolean) => void;
}) {
  const [ready, setReady] = useState(true);
  const [me, setMe] = useState<Me | null>(null);
  const [isOperator, setIsOperator] = useState(false);
  const [canPost, setCanPost] = useState(!readOnly);
  const [canModerate, setCanModerate] = useState(false);
  const [available, setAvailable] = useState(initialAvailable);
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
  const [initialLoading, setInitialLoading] = useState(true);
  const [olderLoading, setOlderLoading] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const markedRead = useRef(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const sigRef = useRef("");
  const afterRef = useRef("");
  const stickRef = useRef(true);
  const prependAnchor = useRef<{ height: number; top: number } | null>(null);
  const olderRef = useRef<string | null>(null);
  const loadingOlder = useRef(false);
  const pollQueued = useRef(false);
  const sendingRef = useRef(false);
  const statusScrollRef = useRef<number | null>(null);
  const pendingStatusRef = useRef(new Map<string, ChatMessage["request_status"]>());
  const statusGenRef = useRef(new Map<string, number>());
  const tail = useRef(Promise.resolve());
  const availableRef = useRef(initialAvailable);
  const confirmedRef = useRef(initialAvailable);
  const onAvailableRef = useRef(onAvailable);
  onAvailableRef.current = onAvailable;
  olderRef.current = olderCursor;

  const enqueue = useCallback((task: () => Promise<void>) => {
    const run = tail.current.then(task, task);
    tail.current = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }, []);

  const rememberCursor = (rows: ChatMessage[]) => {
    const last = rows[rows.length - 1];
    if (last) afterRef.current = last.created_at;
  };

  const noteAvailable = useCallback((value: boolean) => {
    if (availableRef.current === value) return;
    availableRef.current = value;
    setAvailable(value);
    onAvailableRef.current(value);
  }, []);

  const acceptServerAvailable = useCallback((value: boolean) => {
    confirmedRef.current = value;
    noteAvailable(value);
  }, [noteAvailable]);

  const openPhoto = useCallback((path: string) => setZoom(path), []);

  const applyMeta = useCallback((body: {
    ready?: boolean;
    available?: boolean;
    isOperator?: boolean;
    canPost?: boolean;
    canModerate?: boolean;
    me?: Me;
    sig?: string;
  }, genAtStart: number) => {
    if (body.sig) sigRef.current = body.sig;
    setReady(body.ready !== false);
    if (typeof body.available === "boolean" && genAtStart === presenceGen.current) {
      acceptServerAvailable(body.available);
    }
    if (typeof body.isOperator === "boolean") setIsOperator(body.isOperator);
    if (typeof body.canPost === "boolean") setCanPost(body.canPost);
    if (typeof body.canModerate === "boolean") setCanModerate(body.canModerate);
    if (body.me) setMe(body.me);
  }, [acceptServerAvailable, presenceGen]);

  const mergeDelta = useCallback((body: {
    messages?: ChatMessage[];
    removedIds?: string[];
    patches?: { id: string; request_status: ChatMessage["request_status"] }[];
    statusSnapshot?: boolean;
    reactionIds?: string[];
    reactions?: Reaction[];
    quotes?: QuoteRow[];
    reads?: ReadRow[];
  }) => {
    setMessages((current) => {
      let next = mergeChatMessages(current, {
        ...body,
        statusSnapshot: body.statusSnapshot === true,
      });
      pendingStatusRef.current.forEach((status, id) => {
        next = mergeChatMessages(next, { patches: [{ id, request_status: status }] });
      });
      if (next !== current) {
        const sameOrder =
          next.length === current.length && next.every((row, index) => row.id === current[index]?.id);
        if (sameOrder) statusScrollRef.current = listRef.current?.scrollTop ?? 0;
        else rememberCursor(next);
      }
      return next;
    });
    if (body.reactionIds && body.reactionIds.length > 0) {
      setReactions((current) => mergeReactions(current, body.reactions ?? [], body.reactionIds ?? []));
    }
    if (body.reads) {
      setReads((current) => (sameReads(current, body.reads ?? []) ? current : body.reads ?? []));
    }
    if (body.quotes && body.quotes.length > 0) {
      setQuotes((current) => {
        const seen = new Set(current.map((row) => row.id));
        const extra = body.quotes?.filter((row) => !seen.has(row.id)) ?? [];
        return extra.length > 0 ? current.concat(extra) : current;
      });
    }
  }, []);

  const loadInitial = useCallback(async () => {
    const genAtStart = presenceGen.current;
    const res = await authedFetch("/api/bff/support-chat");
    if (!res.ok) {
      setError("チャットを表示できません。");
      setInitialLoading(false);
      return;
    }
    const body = await readJson<{
      sig?: string;
      messages?: ChatMessage[];
      reactions?: Reaction[];
      reads?: ReadRow[];
      quotes?: QuoteRow[];
      ready?: boolean;
      available?: boolean;
      isOperator?: boolean;
      canPost?: boolean;
      canModerate?: boolean;
      me?: Me;
    }>(res);
    applyMeta(body, genAtStart);
    if (!sendingRef.current) setError(null);
    const rows = body.messages ?? [];
    setMessages(rows);
    rememberCursor(rows);
    setReactions(body.reactions ?? []);
    setReads(body.reads ?? []);
    setQuotes(body.quotes ?? []);
    setOlderCursor(rows.length >= PAGE ? rows[0]?.created_at ?? null : null);
    stickRef.current = true;
    setInitialLoading(false);
  }, [applyMeta, presenceGen]);

  const pollDelta = useCallback(async () => {
    const genAtStart = presenceGen.current;
    const params = new URLSearchParams();
    if (sigRef.current) params.set("sig", sigRef.current);
    if (afterRef.current) params.set("after", afterRef.current);
    const res = await authedFetch(`/api/bff/support-chat?${params.toString()}`);
    if (!res.ok) return;
    const body = await readJson<{
      unchanged?: boolean;
      sig?: string;
      available?: boolean;
      ready?: boolean;
      messages?: ChatMessage[];
      removedIds?: string[];
      patches?: { id: string; request_status: ChatMessage["request_status"] }[];
      statusSnapshot?: boolean;
      reactionIds?: string[];
      reactions?: Reaction[];
      quotes?: QuoteRow[];
      reads?: ReadRow[];
    }>(res);
    if (body.sig) sigRef.current = body.sig;
    if (typeof body.available === "boolean" && genAtStart === presenceGen.current) {
      acceptServerAvailable(body.available);
    }
    if (body.unchanged) return;
    mergeDelta(body);
  }, [acceptServerAvailable, mergeDelta, presenceGen]);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      if (stopped || document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => void run(), POLL_MS);
    };
    const run = () => {
      if (stopped || document.visibilityState !== "visible") return;
      if (pollQueued.current) {
        schedule();
        return;
      }
      pollQueued.current = true;
      void enqueue(async () => {
        try {
          if (!sigRef.current) await loadInitial();
          else await pollDelta();
        } catch {
          if (!stopped) {
            setError("チャットを表示できません。");
            setInitialLoading(false);
          }
        } finally {
          pollQueued.current = false;
        }
      }).then(() => {
        if (!stopped && document.visibilityState === "visible") schedule();
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
      else window.clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisible);
    void run();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enqueue, loadInitial, pollDelta]);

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

  const loadOlder = useCallback(() => {
    const cursor = olderRef.current;
    if (!cursor || loadingOlder.current) return;
    loadingOlder.current = true;
    setOlderLoading(true);
    void enqueue(async () => {
      try {
        const res = await authedFetch(`/api/bff/support-chat?before=${encodeURIComponent(cursor)}`);
        if (!res.ok) {
          setError("過去の投稿を取得できません。");
          return;
        }
        const body = await readJson<{ messages?: ChatMessage[]; reactions?: Reaction[]; quotes?: QuoteRow[] }>(res);
        const older = body.messages ?? [];
        setMessages((current) => {
          const seen = new Set(current.map((row) => row.id));
          const extra = older.filter((row) => !seen.has(row.id));
          if (extra.length === 0) return current;
          const node = listRef.current;
          if (node) prependAnchor.current = { height: node.scrollHeight, top: node.scrollTop };
          return [...extra, ...current];
        });
        if (older.length > 0) {
          setReactions((current) => mergeReactions(current, body.reactions ?? [], older.map((row) => row.id)));
        }
        if (body.quotes && body.quotes.length > 0) {
          setQuotes((current) => {
            const seen = new Set(current.map((row) => row.id));
            const extra = (body.quotes ?? []).filter((row) => !seen.has(row.id));
            return extra.length > 0 ? current.concat(extra) : current;
          });
        }
        setOlderCursor(older.length >= PAGE ? older[0]?.created_at ?? null : null);
      } catch {
        setError("過去の投稿を取得できません。");
      } finally {
        loadingOlder.current = false;
        setOlderLoading(false);
      }
    });
  }, [enqueue]);

  const onListScroll = () => {
    const node = listRef.current;
    if (!node) return;
    stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    if (node.scrollHeight <= node.clientHeight + 8) return;
    if (node.scrollTop < 48) loadOlder();
  };

  useLayoutEffect(() => {
    const node = listRef.current;
    if (!node) return;
    if (prependAnchor.current) {
      const anchor = prependAnchor.current;
      prependAnchor.current = null;
      node.scrollTop = node.scrollHeight - anchor.height + anchor.top;
      return;
    }
    if (statusScrollRef.current != null) {
      node.scrollTop = statusScrollRef.current;
      statusScrollRef.current = null;
      return;
    }
    if (stickRef.current) node.scrollTop = node.scrollHeight;
  }, [messages]);

  const quoteMap = useMemo(() => {
    const map = new Map<string, QuoteRow>();
    quotes.forEach((row) => map.set(row.id, row));
    return map;
  }, [quotes]);

  const send = () => {
    if (!canPost || busy || sendingRef.current) return;
    if (me?.shared && !senderName.trim()) {
      setError("送信者を選択してください。");
      return;
    }
    const draft = text;
    const draftImage = image;
    const draftQuote = quote;
    const draftRequest = asRequest;
    const draftSender = senderName;
    sendingRef.current = true;
    setBusy(true);
    setError(null);
    void enqueue(async () => {
      try {
        let imagePath = "";
        if (draftImage) {
          const compressed = await compressChatImage(draftImage);
          const form = new FormData();
          form.append("file", compressed, "chat.jpg");
          const uploaded = await authedFetch("/api/bff/support-chat/image", {
            method: "POST",
            body: form,
          });
          const uploadedBody = await readJson<{ path?: string; error?: string }>(uploaded);
          if (!uploaded.ok || !uploadedBody.path) {
            setError(uploadedBody.error || "画像を送信できません。");
            return;
          }
          imagePath = uploadedBody.path;
        }
        const res = await authedFetch("/api/bff/support-chat", {
          method: "POST",
          body: JSON.stringify({
            action: "message",
            body: draft,
            imagePath,
            senderName: draftSender,
            quoteId: draftQuote?.id ?? null,
            asRequest: draftRequest,
          }),
        });
        const result = await readJson<{ error?: string; message?: ChatMessage }>(res);
        if (!res.ok || !result.message) {
          setError(result.error || "送信できません。");
          return;
        }
        setText("");
        setImage(null);
        setQuote(null);
        setAsRequest(false);
        stickRef.current = true;
        setMessages((current) => {
          const next = mergeChatMessages(current, { messages: [result.message as ChatMessage] });
          rememberCursor(next);
          return next;
        });
        if (draftQuote) {
          setQuotes((current) =>
            current.some((row) => row.id === draftQuote.id)
              ? current
              : current.concat([
                  {
                    id: draftQuote.id,
                    body: draftQuote.body,
                    sender_name: draftQuote.sender_name,
                    deleted_at: null,
                  },
                ])
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "送信できません。");
      } finally {
        sendingRef.current = false;
        setBusy(false);
      }
    });
  };

  const applyLocalStatus = (id: string, status: ChatMessage["request_status"]) => {
    setMessages((current) => {
      const next = mergeChatMessages(current, { patches: [{ id, request_status: status }] });
      if (next !== current) statusScrollRef.current = listRef.current?.scrollTop ?? 0;
      return next;
    });
  };

  const changeStatus = (message: ChatMessage, status: ChatMessage["request_status"]) => {
    if (!isOperator || !canPost || message.request_status === status) return;
    const previous = message.request_status;
    const gen = (statusGenRef.current.get(message.id) ?? 0) + 1;
    statusGenRef.current.set(message.id, gen);
    pendingStatusRef.current.set(message.id, status);
    setError(null);
    applyLocalStatus(message.id, status);
    void enqueue(async () => {
      try {
        const res = await authedFetch("/api/bff/support-chat", {
          method: "POST",
          body: JSON.stringify({ action: "status", id: message.id, status }),
        });
        const result = await readJson<{ error?: string }>(res);
        if (!res.ok) {
          if (statusGenRef.current.get(message.id) === gen) {
            pendingStatusRef.current.delete(message.id);
            applyLocalStatus(message.id, previous);
            setError(result.error || "対応状況を保存できません。");
          }
          return;
        }
        if (statusGenRef.current.get(message.id) === gen) {
          pendingStatusRef.current.delete(message.id);
        }
      } catch {
        if (statusGenRef.current.get(message.id) === gen) {
          pendingStatusRef.current.delete(message.id);
          applyLocalStatus(message.id, previous);
          setError("対応状況を保存できません。");
        }
      }
    });
  };

  const toggleReaction = (messageId: string, emoji: string) => {
    if (!canPost || !me) return;
    const deviceId = me.deviceId;
    setError(null);
    void enqueue(async () => {
      const res = await authedFetch("/api/bff/support-chat", {
        method: "POST",
        body: JSON.stringify({ action: "react", id: messageId, emoji }),
      });
      const result = await readJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(result.error || "リアクションを保存できません。");
        return;
      }
      setReactions((current) => {
        const exists = current.some(
          (row) => row.message_id === messageId && row.emoji === emoji && row.device_id === deviceId
        );
        if (exists) {
          return current.filter(
            (row) => !(row.message_id === messageId && row.emoji === emoji && row.device_id === deviceId)
          );
        }
        return current.concat([{ message_id: messageId, device_id: deviceId, emoji }]);
      });
    });
  };

  const removeMessage = (id: string) => {
    if (!window.confirm("この投稿を削除しますか？")) return;
    setError(null);
    void enqueue(async () => {
      const res = await authedFetch("/api/bff/support-chat", {
        method: "POST",
        body: JSON.stringify({ action: "delete", id }),
      });
      const result = await readJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(result.error || "削除できませんでした。");
        return;
      }
      setMessages((current) => mergeChatMessages(current, { removedIds: [id] }));
    });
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
    <div className="support-chat-overlay fixed inset-0 z-50 flex items-stretch justify-center bg-black/40 p-2 sm:items-center sm:p-4">
      <div className="support-chat-panel flex h-full w-full max-w-lg flex-col bg-[#7494c0] sm:h-[80vh] sm:rounded-2xl sm:shadow-xl">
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
                  const next = !availableRef.current;
                  presenceGen.current += 1;
                  const gen = presenceGen.current;
                  noteAvailable(next);
                  void enqueue(async () => {
                    try {
                      const res = await authedFetch("/api/bff/support-chat", {
                        method: "POST",
                        body: JSON.stringify({ action: "presence", available: next }),
                      });
                      if (!res.ok) {
                        if (presenceGen.current === gen) noteAvailable(confirmedRef.current);
                        let message = "対応状況を更新できません。";
                        try {
                          const result = await readJson<{ error?: string }>(res);
                          if (result.error) message = result.error;
                        } catch {
                          // 応答本文が読めなくても、色は保存済みの状態へ戻している。
                        }
                        if (presenceGen.current === gen) setError(message);
                        return;
                      }
                      const result = await readJson<{ available?: boolean }>(res);
                      if (typeof result.available !== "boolean") return;
                      confirmedRef.current = result.available;
                      if (presenceGen.current === gen) acceptServerAvailable(result.available);
                    } catch {
                      if (presenceGen.current === gen) {
                        noteAvailable(confirmedRef.current);
                        setError("対応状況を更新できません。");
                      }
                    }
                  });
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
        <div ref={listRef} onScroll={onListScroll} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
          {olderLoading && (
            <p className="text-center text-[11px] font-bold text-white" role="status">
              <span className="inline-flex items-center gap-1 rounded-full bg-black/30 px-2 py-0.5">
                <ChatSpinner className="h-3 w-3" />
                読み込み中...
              </span>
            </p>
          )}
          {initialLoading && messages.length === 0 && (
            <div className="flex min-h-[8rem] items-center justify-center text-white" role="status">
              <span className="inline-flex items-center gap-2 text-sm font-bold">
                <ChatSpinner className="h-5 w-5" />
                読み込み中...
              </span>
            </div>
          )}
          {olderCursor && (
            <button
              type="button"
              disabled={olderLoading}
              className="mx-auto block min-h-10 rounded-full bg-white/80 px-3 py-1 text-xs font-bold disabled:opacity-60"
              onClick={() => loadOlder()}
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
                  <div className={`flex max-w-[80%] flex-col ${mine ? "items-end" : "items-start"}`}>
                    <div className={`w-full rounded-2xl px-3 py-2 text-sm ${mine ? "bg-[#95ec69]" : "bg-white"}`}>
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
                      {message.image_path && <ChatPhoto path={message.image_path} onOpen={openPhoto} />}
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
                              onClick={() => toggleReaction(message.id, emoji)}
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
                            onClick={() => removeMessage(message.id)}
                          >
                            削除
                          </button>
                        )}
                      </div>
                    </div>
                    {message.request_status && (
                      <p
                        className={`mt-1 inline-block rounded-md border-2 px-2 py-0.5 text-xs font-bold ${
                          STATUS_TONE[message.request_status].label
                        }`}
                      >
                        {STATUS_LABEL[message.request_status]}
                      </p>
                    )}
                    {isOperator && canPost && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(["open", "doing", "done"] as const).map((status) => {
                          const selected = message.request_status === status;
                          return (
                            <button
                              key={status}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => changeStatus(message, status)}
                              className={`min-h-11 min-w-[4.5rem] rounded-lg border-2 px-2 py-1 text-xs font-bold sm:px-3 sm:text-sm ${
                                selected ? STATUS_TONE[status].on : STATUS_TONE[status].off
                              }`}
                            >
                              {selected ? "✓ " : ""}
                              {STATUS_LABEL[status]}
                            </button>
                          );
                        })}
                        {message.request_status && (
                          <button
                            type="button"
                            onClick={() => changeStatus(message, null)}
                            className="min-h-11 rounded-lg border-2 border-slate-500 bg-white px-2 py-1 text-xs font-bold text-slate-800 sm:px-3 sm:text-sm"
                          >
                            解除
                          </button>
                        )}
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
          {busy && (
            <p className="mb-1 flex items-center gap-1 text-xs font-bold text-slate-700" role="status">
              <ChatSpinner className="h-3.5 w-3.5" />
              送信中...
            </p>
          )}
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
              aria-busy={busy}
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
