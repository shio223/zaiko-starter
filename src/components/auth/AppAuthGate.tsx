"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { AuthLockProvider, useAuthLock } from "@/components/auth/AuthLockProvider";
import { AnnouncementPopup } from "@/components/announcements/AnnouncementPopup";
import { publishUnlockToken } from "@/lib/api/authed-fetch";
import { fetchDeviceStatus } from "@/lib/auth/device-status-client";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import { isSupabaseConfigured } from "@/lib/supabase/env";

const PUBLIC_PATHS = new Set(["/login", "/proto-lock"]);

function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

function isRegistrationClaimPath(pathname: string): boolean {
  return pathname.startsWith("/r/");
}

/**
 * 解除トークンを業務 API 向けに公開してから children をマウントする。
 * useEffect 順による 401 競合を避けるため useLayoutEffect + ゲートを使う（render 中の副作用はしない）。
 */
function UnlockTokenBridge({
  children,
  legacyBypass,
}: {
  children: ReactNode;
  legacyBypass: boolean;
}) {
  const { unlockToken, lockNow, scheduleDisplay } = useAuthLock();
  const pathname = usePathname();
  const router = useRouter();

  const scheduleDisplayPath =
    pathname === "/schedule" ||
    pathname === "/schedule/month" ||
    pathname === "/service-records";

  useEffect(() => {
    if (!scheduleDisplay) return;
    if (scheduleDisplayPath) return;
    router.replace("/schedule?display=always");
  }, [scheduleDisplay, scheduleDisplayPath, router]);

  useEffect(() => {
    if (!scheduleDisplay) return;
    if (!scheduleDisplayPath) return;
    if (pathname === "/service-records") return;
    if (window.location.search.includes("display=always")) return;
    const next =
      pathname === "/schedule/month"
        ? "/schedule/month?display=always"
        : "/schedule?display=always";
    router.replace(next);
  }, [scheduleDisplay, scheduleDisplayPath, pathname, router]);
  const [apiReady, setApiReady] = useState(false);

  useLayoutEffect(() => {
    publishUnlockToken(unlockToken);
    setApiReady(Boolean(unlockToken) || legacyBypass);
  }, [unlockToken, legacyBypass]);

  useLayoutEffect(() => {
    return () => {
      publishUnlockToken(null);
      setApiReady(false);
    };
  }, []);

  useEffect(() => {
    const onAuthRequired = () => {
      void lockNow();
    };
    window.addEventListener("zaiko:auth-required", onAuthRequired);
    return () => window.removeEventListener("zaiko:auth-required", onAuthRequired);
  }, [lockNow]);

  if (legacyBypass) {
    return <>{children}</>;
  }

  // トークン公開が layout で終わるまで業務画面（children）を出さない
  if (unlockToken && !apiReady) {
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

  if (!unlockToken) {
    return null;
  }

  if (scheduleDisplay && !scheduleDisplayPath) {
    return (
      <div className="flex min-h-screen items-center justify-center text-lg text-slate-600">
        スケジュールを表示しています…
      </div>
    );
  }

  return (
    <>
      {children}
      <AnnouncementPopup />
    </>
  );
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

  const legacyBypass = legacyChecked && legacySession;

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
        const statusRes = await fetchDeviceStatus();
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
        // 移行期間の旧ログイン迂回は is_app_user のみで判定する。
        // admin であること自体では迂回しないが、admin でも is_app_user なら業務ログインは従来どおり可。
        // （管理者 API は別途 is_app_admin / requireAdmin。端末ロック解除にも admin を流用しない）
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

  // Provider を付け外ししない（解除トークンの消失・意図しない再マウントを防ぐ）
  return (
    <AuthLockProvider legacyBypass={legacyBypass}>
      <UnlockTokenBridge legacyBypass={legacyBypass}>{children}</UnlockTokenBridge>
    </AuthLockProvider>
  );
}
