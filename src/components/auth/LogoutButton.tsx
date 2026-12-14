"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";

/** 共通トップ用の控えめなログアウト */
export function LogoutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const handleLogout = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      const supabase = createBrowserSupabaseClient();
      // 代表アカウント共有のため、この端末のセッションだけを破棄する（他端末は維持）
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });
      const { clearScheduleMemoryCache } = await import("@/lib/schedule/schedule-memory-cache");
      clearScheduleMemoryCache();
      await supabase.auth.signOut({ scope: "local" });
      router.replace("/login");
      router.refresh();
    } catch {
      setBusy(false);
      router.replace("/login");
    }
  };

  return (
    <button
      type="button"
      className="top-choice-logout"
      onClick={handleLogout}
      disabled={busy}
    >
      {busy ? "ログアウト中…" : "ログアウト"}
    </button>
  );
}
