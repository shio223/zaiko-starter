"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { DeviceRegistrationScreen } from "@/components/auth/DeviceRegistrationScreen";
import { PasswordUnlockScreen } from "@/components/auth/PasswordUnlockScreen";
import { ForkliftLockPrototype } from "@/components/proto/ForkliftLockPrototype";

type AuthLockContextValue = {
  unlockToken: string | null;
  lockNow: () => Promise<void>;
  isUnlocked: boolean;
};

const AuthLockContext = createContext<AuthLockContextValue>({
  unlockToken: null,
  lockNow: async () => undefined,
  isUnlocked: false,
});

export function useAuthLock(): AuthLockContextValue {
  return useContext(AuthLockContext);
}

type StatusResponse = {
  configured?: boolean;
  registered?: boolean;
  unlocked?: boolean;
  requiresPassword?: boolean;
};

/**
 * 端末登録・ロック解除ゲート
 * - 解除トークンはメモリのみ（Cookie / localStorage に保存しない）
 * - 再読み込み・新しいタブでは必ず再ロック
 * - 5回不正解後はサーバー管理の requiresPassword で ID・パスワード画面へ
 */
export function AuthLockProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [requiresPassword, setRequiresPassword] = useState(false);
  const [unlockToken, setUnlockToken] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch("/api/auth/device/status", {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        setStatusError("認証状態を確認できませんでした。");
        setReady(true);
        return;
      }
      const data = (await res.json()) as StatusResponse;
      setRegistered(Boolean(data.registered));
      setRequiresPassword(Boolean(data.requiresPassword));
      setStatusError(null);
      setReady(true);
    } catch {
      setStatusError("認証状態を確認できませんでした。");
      setReady(true);
    } finally {
      window.clearTimeout(timeout);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // hydration / HMR で useEffect が遅延しても固着しない
    const failSafe = window.setTimeout(() => {
      if (!cancelled) setReady(true);
    }, 1500);

    void (async () => {
      await refreshStatus();
      if (!cancelled) {
        window.clearTimeout(failSafe);
      }
    })();

    const handler = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setUnlockToken(null);
      }
    };
    window.addEventListener("pageshow", handler);
    return () => {
      cancelled = true;
      window.clearTimeout(failSafe);
      window.removeEventListener("pageshow", handler);
    };
  }, [refreshStatus]);

  const lockNow = useCallback(async () => {
    const token = unlockToken;
    setUnlockToken(null);
    try {
      await fetch("/api/auth/device/lock", {
        method: "POST",
        credentials: "include",
        headers: token ? { "X-Unlock-Token": token } : undefined,
        cache: "no-store",
      });
    } catch {
      // ローカル状態は既にロック済み
    }
  }, [unlockToken]);

  const value: AuthLockContextValue = {
    unlockToken,
    lockNow,
    isUnlocked: Boolean(unlockToken),
  };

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
            setRegistered(true);
            setUnlockToken(null);
          }}
        />
      </AuthLockContext.Provider>
    );
  }

  if (!unlockToken && requiresPassword) {
    return (
      <AuthLockContext.Provider value={value}>
        <PasswordUnlockScreen
          onUnlocked={(token) => {
            setRequiresPassword(false);
            setUnlockToken(token);
          }}
        />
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
          onUnlocked={(token) => {
            setRequiresPassword(false);
            setUnlockToken(token);
          }}
          onRequiresPassword={() => {
            setRequiresPassword(true);
          }}
        />
      </AuthLockContext.Provider>
    );
  }

  return (
    <AuthLockContext.Provider value={value}>{children}</AuthLockContext.Provider>
  );
}
