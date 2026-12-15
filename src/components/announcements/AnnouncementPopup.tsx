"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthLock } from "@/components/auth/AuthLockProvider";
import { authedFetch } from "@/lib/api/authed-fetch";

type PendingItem = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  expiresAt: string | null;
};

const POLL_MS = 28_000;

/**
 * 解除後の業務画面上に重ねて表示。下の入力状態はアンマウントしない。
 * ロック画面では AuthLockProvider が children を出さないため、ここは動かない。
 */
export function AnnouncementPopup() {
  const { isUnlocked, unlockToken } = useAuthLock();
  const [queue, setQueue] = useState<PendingItem[]>([]);
  const [acking, setAcking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const inflightRef = useRef(false);

  const current = queue[0] ?? null;

  const mergeQueue = useCallback((items: PendingItem[]) => {
    setQueue(() => {
      for (const item of items) seenRef.current.add(item.id);
      // サーバー未確認のみ（確認済みは再表示しない）
      return [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
  }, []);

  const refresh = useCallback(async () => {
    if (!isUnlocked || !unlockToken) return;
    if (inflightRef.current) return;
    inflightRef.current = true;
    try {
      const res = await authedFetch("/api/announcements/pending", {
        method: "GET",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { announcements?: PendingItem[] };
      mergeQueue(Array.isArray(data.announcements) ? data.announcements : []);
    } catch {
      // 一時エラーではポップアップを無理に閉じない
    } finally {
      inflightRef.current = false;
    }
  }, [isUnlocked, unlockToken, mergeQueue]);

  useEffect(() => {
    if (!isUnlocked) {
      setQueue([]);
      return;
    }
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [isUnlocked, refresh]);

  const ack = async () => {
    if (!current || acking) return;
    setAcking(true);
    setError(null);
    try {
      const res = await authedFetch("/api/announcements/ack", {
        method: "POST",
        body: JSON.stringify({ announcementId: current.id }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        setError(data.error ?? "確認の送信に失敗しました。");
        setAcking(false);
        return;
      }
      setQueue((prev) => prev.filter((x) => x.id !== current.id));
      setAcking(false);
      void refresh();
    } catch {
      setError("通信エラーです。時間をおいて再度お試しください。");
      setAcking(false);
    }
  };

  if (!isUnlocked || !current) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="announcement-title"
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 10050,
        background: "rgba(15, 23, 42, 0.45)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "520px",
          background: "#fffef8",
          border: "2px solid #c4b59a",
          borderRadius: "16px",
          padding: "20px 18px",
          boxShadow: "0 12px 40px rgba(0,0,0,0.25)",
          fontFamily:
            '"Hiragino Kaku Gothic ProN", "Hiragino Sans", "Meiryo", "Yu Gothic UI", sans-serif',
          color: "#3a3127",
        }}
      >
        <p
          style={{
            margin: "0 0 8px",
            fontSize: "13px",
            fontWeight: 700,
            color: "#6b5e4e",
          }}
        >
          お知らせ
          {queue.length > 1 ? `（残り ${queue.length} 件）` : ""}
        </p>
        <h2
          id="announcement-title"
          style={{
            margin: "0 0 12px",
            fontSize: "22px",
            fontWeight: 700,
            lineHeight: 1.35,
            wordBreak: "break-word",
          }}
        >
          {current.title}
        </h2>
        <div
          style={{
            margin: "0 0 16px",
            maxHeight: "40vh",
            overflowY: "auto",
            fontSize: "17px",
            lineHeight: 1.55,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {current.body}
        </div>
        {error && (
          <p
            role="alert"
            style={{
              margin: "0 0 12px",
              color: "#b91c1c",
              fontWeight: 700,
              fontSize: "14px",
            }}
          >
            {error}
          </p>
        )}
        <button
          type="button"
          disabled={acking}
          onClick={() => void ack()}
          style={{
            width: "100%",
            minHeight: "48px",
            border: "none",
            borderRadius: "12px",
            background: acking ? "#94a3b8" : "#1e40af",
            color: "#ffffff",
            fontSize: "18px",
            fontWeight: 700,
            cursor: acking ? "default" : "pointer",
          }}
        >
          {acking ? "送信中…" : "確認しました"}
        </button>
      </div>
    </div>
  );
}
