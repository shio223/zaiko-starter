"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { AuthLockProvider, useAuthLock } from "@/components/auth/AuthLockProvider";
import { setUnlockTokenProvider } from "@/lib/api/authed-fetch";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import { isSupabaseConfigured } from "@/lib/supabase/env";

const PUBLIC_PATHS = new Set(["/login", "/proto-lock"]);

function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

function isRegistrationClaimPath(pathname: string): boolean {
  return pathname.startsWith("/r/");
}

function UnlockTokenBridge({ children }: { children: ReactNode }) {
  const { unlockToken, lockNow } = useAuthLock();

  useEffect(() => {
    setUnlockTokenProvider(() => unlockToken);
    return () => setUnlockTokenProvider(() => null);
  }, [unlockToken]);

  useEffect(() => {
    const onAuthRequired = () => {
      void lockNow();
    };
    window.addEventListener("zaiko:auth-required", onAuthRequired);
    return () => window.removeEventListener("zaiko:auth-required", onAuthRequired);
  }, [lockNow]);

  return <>{children}</>;
}

/**
 * 移行期間:
 * - /login・試作品はゲート対象外
 * - 既存の Supabase Auth（is_app_user）セッションがあればロック画面をバイパス
 *   （本番切替完了後に一般共有アカウントを停止するまで残る迂回経路）
 * - それ以外は端末登録＋フォークリフト解除が必要
 */
export function AppAuthGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // 未ログイン前提で端末ゲートを先に出し、旧ログイン確認は裏で行う
  const [legacySession, setLegacySession] = useState(false);
  const [legacyChecked, setLegacyChecked] = useState(false);

  const bypassGate =
    PUBLIC_PATHS.has(pathname) ||
    isAdminPath(pathname) ||
    isRegistrationClaimPath(pathname);

  useEffect(() => {
    // 管理者・公開パスでは旧ログイン確認を走らせない（不要な再描画を避ける）
    if (bypassGate) {
      setLegacySession(false);
      setLegacyChecked(true);
      return;
    }

    let cancelled = false;
    const failSafe = window.setTimeout(() => {
      if (!cancelled) {
        setLegacySession(false);
        setLegacyChecked(true);
      }
    }, 2500);

    (async () => {
      try {
        // 正式切替後は旧ログイン迂回を使わない（サーバー設定を status で確認）
        const statusRes = await fetch("/api/auth/device/status", {
          credentials: "include",
          cache: "no-store",
        });
        if (statusRes.ok) {
          const status = (await statusRes.json()) as { legacyBypassAllowed?: boolean };
          if (status.legacyBypassAllowed === false) {
            if (!cancelled) {
              setLegacySession(false);
              setLegacyChecked(true);
            }
            return;
          }
        }

        if (!isSupabaseConfigured()) {
          if (!cancelled) {
            setLegacySession(false);
            setLegacyChecked(true);
          }
          return;
        }
        const supabase = createBrowserSupabaseClient();
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session?.user) {
          if (!cancelled) {
            setLegacySession(false);
            setLegacyChecked(true);
          }
          return;
        }
        // 管理者セッションは業務ロック解除に流用しない
        const { data: isAdmin } = await supabase.rpc("is_app_admin");
        if (isAdmin === true) {
          if (!cancelled) {
            setLegacySession(false);
            setLegacyChecked(true);
          }
          return;
        }
        const { data: allowed } = await supabase.rpc("is_app_user");
        if (!cancelled) {
          setLegacySession(allowed === true);
          setLegacyChecked(true);
        }
      } catch {
        if (!cancelled) {
          setLegacySession(false);
          setLegacyChecked(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(failSafe);
    };
  }, [pathname, bypassGate]);

  if (bypassGate) {
    return <>{children}</>;
  }

  // 旧ログイン確認中でも、端末登録ゲートを表示して固着を防ぐ
  // （旧ログインが確認できたら後からバイパスへ切替）
  if (legacyChecked && legacySession) {
    return <>{children}</>;
  }

  return (
    <AuthLockProvider>
      <UnlockTokenBridge>{children}</UnlockTokenBridge>
    </AuthLockProvider>
  );
}
