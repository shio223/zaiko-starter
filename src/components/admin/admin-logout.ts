/** 管理者セッションだけを終了し、在庫とスケジュールの選択画面へ戻す。端末登録と業務用の解除は触らない。 */
export async function endAdminSession(): Promise<boolean> {
  const res = await fetch("/api/admin/logout", {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
  });
  if (!res.ok) return false;
  window.location.replace("/");
  return true;
}

/** 戻る操作で復元された管理画面か */
export function isBackForwardNavigation(): boolean {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    return entry?.type === "back_forward";
  } catch {
    return false;
  }
}

/** 戻るで管理画面がキャッシュから復活したら、セッションが無ければトップへ出す */
export function watchAdminPageRestore(onStillValid: () => void): () => void {
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    document.documentElement.style.visibility = "hidden";
    void fetch("/api/admin/session", { credentials: "include", cache: "no-store" })
      .then((res) => {
        if (!res.ok) {
          window.location.replace("/");
          return;
        }
        document.documentElement.style.visibility = "";
        onStillValid();
      })
      .catch(() => {
        window.location.replace("/");
      });
  };
  window.addEventListener("pageshow", onPageShow);
  return () => window.removeEventListener("pageshow", onPageShow);
}
