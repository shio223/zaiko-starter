"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DeviceRegistrationScreen } from "@/components/auth/DeviceRegistrationScreen";
import { PasswordUnlockScreen } from "@/components/auth/PasswordUnlockScreen";
import { ForkliftLockPrototype } from "@/components/proto/ForkliftLockPrototype";
import {
  authedFetch,
  COOKIE_UNLOCK_MARKER,
  publishUnlockToken,
} from "@/lib/api/authed-fetch";
import { fetchDeviceStatus } from "@/lib/auth/device-status-client";

type AuthLockContextValue = {
  unlockToken: string | null;
  lockNow: () => Promise<void>;
  isUnlocked: boolean;
  scheduleDisplay: boolean;
  /** true=フォークリフトロック適用。未取得時は true（安全側） */
  forkliftLockEnabled: boolean;
  /** 端末の管理用名称（管理者変更が status 経由で届く） */
  deviceLabel: string | null;
};

const AuthLockContext = createContext<AuthLockContextValue>({
  unlockToken: null,
  lockNow: async () => undefined,
  isUnlocked: false,
  scheduleDisplay: false,
  forkliftLockEnabled: true,
  deviceLabel: null,
});

export function useAuthLock(): AuthLockContextValue {
  return useContext(AuthLockContext);
}

type StatusResponse = {
  configured?: boolean;
  registered?: boolean;
  unlocked?: boolean;
  requiresPassword?: boolean;
  idleExpiresAt?: string | null;
  absoluteExpiresAt?: string | null;
  unlockedOn?: string | null;
  reason?: string | null;
  scheduleDisplay?: boolean;
  /** 省略・不明時はクライアント側で true 扱い */
  forkliftLockEnabled?: boolean;
  deviceLabel?: string | null;
};

type AuthLockProviderProps = {
  children: ReactNode;
  /**
   * 移行期間: 旧ログイン（is_app_user）でロックをスキップする。
   * AppAuthGate 側で Provider を付け外しせず prop で切り、解除トークン状態の消失を防ぐ。
   */
  legacyBypass?: boolean;
};

/**
 * 端末登録・ロック解除ゲート
 * - 解除トークンはメモリと HttpOnly Cookie で扱う。localStorage / sessionStorage には保存しない
 * - 有効な解除は再読み込み・新しいタブ・ブラウザ再起動でも復元する
 * - イラスト解除の失敗回数による ID・パスワード切替は廃止（常にフォークリフト再挑戦可）
 */
export function AuthLockProvider({
  children,
  legacyBypass = false,
}: AuthLockProviderProps) {
  const [ready, setReady] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [requiresPassword, setRequiresPassword] = useState(false);
  const [unlockToken, setUnlockToken] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [idleExpiresAt, setIdleExpiresAt] = useState<string | null>(null);
  const [absoluteExpiresAt, setAbsoluteExpiresAt] = useState<string | null>(null);
  const [unlockedOn, setUnlockedOn] = useState<string | null>(null);
  const [scheduleDisplay, setScheduleDisplay] = useState(false);
  const [forkliftLockEnabled, setForkliftLockEnabled] = useState(true);
  const [deviceLabel, setDeviceLabel] = useState<string | null>(null);
  const mountCountRef = useRef(0);
  const lastActivitySentRef = useRef(0);
  const unlockTokenRef = useRef<string | null>(null);
  unlockTokenRef.current = unlockToken;
  const lockNowRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    mountCountRef.current += 1;
    if (process.env.NODE_ENV === "development") {
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.has("lockDebug")) {
          console.info(
            "[AuthLockProvider] mount",
            mountCountRef.current,
            "(token/auth secrets not logged)"
          );
        }
      } catch {
        // ignore
      }
    }
    return () => {
      if (process.env.NODE_ENV === "development") {
        try {
          const params = new URLSearchParams(window.location.search);
          if (params.has("lockDebug")) {
            console.info("[AuthLockProvider] unmount", mountCountRef.current);
          }
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
      const res = await Promise.race([
        fetchDeviceStatus(),
        new Promise<Response>((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(new Error("timeout")));
        }),
      ]);
      if (!res.ok) {
        // 通信・サーバーエラー時は未登録とみなさない（登録画面へ落とさない）
        setForkliftLockEnabled(true);
        setStatusError("認証状態を確認できませんでした。ネットワークを確認して再試行してください。");
        setReady(true);
        return;
      }
      const data = (await res.json()) as StatusResponse;
      setRegistered(Boolean(data.registered));
      // パスワード切替廃止後も API 互換のためフィールドは残るが、UI では使わない
      setRequiresPassword(false);
      setScheduleDisplay(Boolean(data.scheduleDisplay));
      // フラグ欠落・不明はロック有効（安全側）
      const lockEnabled = data.forkliftLockEnabled !== false;
      setForkliftLockEnabled(lockEnabled);
      setDeviceLabel(
        typeof data.deviceLabel === "string" && data.deviceLabel.trim()
          ? data.deviceLabel.trim()
          : null
      );
      if (data.scheduleDisplay && data.registered) {
        setUnlockToken((current) => current ?? COOKIE_UNLOCK_MARKER);
        setIdleExpiresAt(null);
        setAbsoluteExpiresAt(null);
        setUnlockedOn(null);
        publishUnlockToken(COOKIE_UNLOCK_MARKER);
      } else if (data.registered && !lockEnabled) {
        // ロックOFF: 解除セッションなしで業務画面へ（サーバー認可が正）
        setUnlockToken(COOKIE_UNLOCK_MARKER);
        setIdleExpiresAt(null);
        setAbsoluteExpiresAt(null);
        setUnlockedOn(null);
        publishUnlockToken(COOKIE_UNLOCK_MARKER);
      } else if (data.unlocked) {
        setUnlockToken((current) => current ?? COOKIE_UNLOCK_MARKER);
        setIdleExpiresAt(data.idleExpiresAt ?? null);
        setAbsoluteExpiresAt(data.absoluteExpiresAt ?? null);
        setUnlockedOn(data.unlockedOn ?? null);
      } else if (unlockTokenRef.current) {
        // ロックONに戻った／セッション失効／登録解除
        publishUnlockToken(null);
        setUnlockToken(null);
        setScheduleDisplay(false);
        setIdleExpiresAt(null);
        setAbsoluteExpiresAt(null);
        setUnlockedOn(null);
        void import("@/lib/schedule/schedule-memory-cache").then((mod) => {
          mod.clearScheduleMemoryCache();
        });
      } else {
        setScheduleDisplay(false);
      }
      setStatusError(null);
      setReady(true);
    } catch {
      // 一時的な通信エラーを未登録と誤判定しない（registered は変更しない）
      setForkliftLockEnabled(true);
      setStatusError("認証状態を確認できませんでした。ネットワークを確認して再試行してください。");
      setReady(true);
    } finally {
      window.clearTimeout(timeout);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // タイムアウト時も未登録画面へ落とさず、再試行を促す
    const failSafe = window.setTimeout(() => {
      if (!cancelled) {
        setStatusError("認証状態を確認できませんでした。ネットワークを確認して再試行してください。");
        setReady(true);
      }
    }, 10000);

    void (async () => {
      await refreshStatus();
      if (!cancelled) {
        window.clearTimeout(failSafe);
      }
    })();

    const revalidate = () => {
      void refreshStatus();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshStatus();
      }
    };
    window.addEventListener("pageshow", revalidate);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearTimeout(failSafe);
      window.removeEventListener("pageshow", revalidate);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshStatus]);

  // 登録済み端末は既存の status ポーリングで管理画面のロック切替を取り込む（新規エンドポイントは増やさない）
  useEffect(() => {
    if (!registered) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshStatus();
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [registered, refreshStatus]);

  // ロックONの通常解除セッションだけ、アイドル／絶対期限／日付跨ぎを監視する
  useEffect(() => {
    if (!unlockToken || scheduleDisplay || !forkliftLockEnabled) return;

    const sendActivity = () => {
      const now = Date.now();
      if (now - lastActivitySentRef.current < 60_000) return;
      lastActivitySentRef.current = now;
      void authedFetch("/api/auth/device/activity", { method: "POST" })
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as {
            idleExpiresAt?: string;
            absoluteExpiresAt?: string;
          };
          if (data.idleExpiresAt) setIdleExpiresAt(data.idleExpiresAt);
          if (data.absoluteExpiresAt) setAbsoluteExpiresAt(data.absoluteExpiresAt);
        })
        .catch(() => undefined);
    };

    const onActivity = () => {
      sendActivity();
    };

    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    window.addEventListener("touchstart", onActivity);
    window.addEventListener("click", onActivity);
    window.addEventListener("input", onActivity);
    window.addEventListener("scroll", onActivity, true);
    window.addEventListener("wheel", onActivity);

    const timer = window.setInterval(() => {
      const now = Date.now();
      if (idleExpiresAt && now >= new Date(idleExpiresAt).getTime()) {
        void lockNowRef.current();
        return;
      }
      if (absoluteExpiresAt && now >= new Date(absoluteExpiresAt).getTime()) {
        void lockNowRef.current();
        return;
      }
      if (unlockedOn) {
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Tokyo",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date());
        if (today !== unlockedOn) {
          void lockNowRef.current();
        }
      }
    }, 30_000);

    return () => {
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
      window.removeEventListener("touchstart", onActivity);
      window.removeEventListener("click", onActivity);
      window.removeEventListener("input", onActivity);
      window.removeEventListener("scroll", onActivity, true);
      window.removeEventListener("wheel", onActivity);
      window.clearInterval(timer);
    };
  }, [
    unlockToken,
    idleExpiresAt,
    absoluteExpiresAt,
    unlockedOn,
    scheduleDisplay,
    forkliftLockEnabled,
  ]);

  /** 業務 API が参照できるよう、state 更新前にトークンを公開する */
  const acceptUnlockToken = useCallback((token: string) => {
    publishUnlockToken(token);
    setRequiresPassword(false);
    setUnlockToken(token);
    lastActivitySentRef.current = 0;
    // トップ表示前に今日の予定を先読み（認証は省略しない）
    void import("@/lib/schedule/prefetch-schedule").then((mod) => {
      void mod.prefetchTodaySchedule();
    });
  }, []);

  const lockNow = useCallback(async () => {
    const token = unlockTokenRef.current;
    publishUnlockToken(null);
    setUnlockToken(null);
    setIdleExpiresAt(null);
    setAbsoluteExpiresAt(null);
    setUnlockedOn(null);
    // 予定キャッシュは端末共有情報のためロック時に破棄する
    const { clearScheduleMemoryCache } = await import("@/lib/schedule/schedule-memory-cache");
    clearScheduleMemoryCache();
    try {
      const headers = new Headers();
      if (token && token !== COOKIE_UNLOCK_MARKER) {
        headers.set("X-Unlock-Token", token);
      }
      await fetch("/api/auth/device/lock", {
        method: "POST",
        credentials: "include",
        headers,
        cache: "no-store",
      });
    } catch {
      // ローカル状態は既にロック済み
    }
  }, []);

  lockNowRef.current = lockNow;

  const value: AuthLockContextValue = {
    unlockToken,
    lockNow,
    isUnlocked: Boolean(unlockToken),
    scheduleDisplay,
    forkliftLockEnabled,
    deviceLabel,
  };

  if (legacyBypass) {
    return (
      <AuthLockContext.Provider value={value}>{children}</AuthLockContext.Provider>
    );
  }

  if (!ready) {
    return (
      <div
        className="flex min-h-screen-safe items-center justify-center text-lg"
        style={{
          minHeight: "100vh",
          background:
            "radial-gradient(ellipse at 50% 42%, #fffefa 0%, #fcf9f2 55%, #f5efe1 100%)",
          color: "#5a4e3f",
        }}
      >
        読み込み中…
      </div>
    );
  }

  if (statusError) {
    return (
      <div
        className="flex min-h-screen-safe flex-col items-center justify-center gap-3 px-4 text-center"
        style={{
          background:
            "radial-gradient(ellipse at 50% 42%, #fffefa 0%, #fcf9f2 55%, #f5efe1 100%)",
          color: "#9f3a38",
        }}
      >
        <p className="text-lg font-bold">{statusError}</p>
        <button
          type="button"
          className="rounded-full bg-[#6d8764] px-5 py-2 text-white"
          onClick={() => void refreshStatus()}
        >
          再試行
        </button>
      </div>
    );
  }

  if (!registered) {
    return (
      <AuthLockContext.Provider value={value}>
        <DeviceRegistrationScreen
          onRegistered={() => {
            publishUnlockToken(null);
            setRegistered(true);
            setUnlockToken(null);
            void import("@/lib/schedule/schedule-memory-cache").then((mod) => {
              mod.clearScheduleMemoryCache();
            });
          }}
        />
      </AuthLockContext.Provider>
    );
  }

  if (!unlockToken && requiresPassword) {
    return (
      <AuthLockContext.Provider value={value}>
        <PasswordUnlockScreen onUnlocked={acceptUnlockToken} />
      </AuthLockContext.Provider>
    );
  }

  if (!unlockToken) {
    return (
      <AuthLockContext.Provider value={value}>
        <ForkliftLockPrototype
          assetBase="/api/auth/device/asset"
          unlockUrl="/api/auth/device/unlock"
          productionMode
          onUnlocked={acceptUnlockToken}
        />
      </AuthLockContext.Provider>
    );
  }

  return (
    <AuthLockContext.Provider value={value}>{children}</AuthLockContext.Provider>
  );
}
