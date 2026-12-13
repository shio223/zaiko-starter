"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { requestPaperScan } from "@/lib/utils/paper-scan-bridge";
import {
  ScheduleDisplayProvider,
  useScheduleDisplay,
} from "@/components/schedule/schedule-display";

const MAIN_TABS = [
  { href: "/schedule", label: "今日の配置", match: (path: string) => path === "/schedule" },
  {
    href: "/schedule/month",
    label: "月間予定",
    match: (path: string) => path === "/schedule/month",
  },
] as const;

/** 在庫画面の Access 風フォントではなく、読みやすい日本語フォントを使う */
const SCHEDULE_FONT_FAMILY =
  '"Hiragino Kaku Gothic ProN", "Hiragino Sans", "Meiryo", "Yu Gothic UI", sans-serif';

const NAV_BASE =
  "inline-flex min-h-16 flex-1 items-center justify-center rounded-xl px-4 text-xl font-bold sm:px-5 sm:text-2xl md:flex-none";

function CameraNavIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-7 w-7 shrink-0">
      <path
        d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="13.5" r="3.5" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function formatUpdatedAt(value: number | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(value));
}

function connectionLabel(state: "online" | "offline" | "reconnecting"): string {
  if (state === "offline") return "切断";
  if (state === "reconnecting") return "再接続中";
  return "接続中";
}

/** スケジュール画面共通の枠（トップへ戻る・画面切り替え・紙スキャン） */
export function ScheduleShell({ children }: { children: ReactNode }) {
  return (
    <ScheduleDisplayProvider>
      <ScheduleShellFrame>{children}</ScheduleShellFrame>
    </ScheduleDisplayProvider>
  );
}

function ScheduleShellFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const display = useScheduleDisplay();
  const router = useRouter();
  useEffect(() => {
    router.prefetch("/schedule");
    router.prefetch("/schedule/month");
    router.prefetch("/");
  }, [router]);
  const onMembers = pathname === "/schedule/members";
  const onBusinessDays = pathname === "/schedule/business-days";
  /** 社員マスタ・営業日設定ではボードが無いため紙スキャンは無効（今日／月間でのみ開く） */
  const paperScanAvailable =
    pathname === "/schedule" || pathname === "/schedule/month";

  if (display.alwaysOn) {
    return (
      <div
        className="fixed inset-0 z-40 overflow-auto bg-slate-50 text-slate-900"
        style={{ fontFamily: SCHEDULE_FONT_FAMILY }}
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-sky-200 bg-white px-3 py-2">
          <span className="text-lg font-bold text-slate-800">今日の配置</span>
          <span className="text-base text-slate-700">最終更新 {formatUpdatedAt(display.lastUpdatedAt)}</span>
          <span className="text-base font-bold text-slate-800">{connectionLabel(display.connection)}</span>
          {!display.lockedDisplay && (
            <button
              type="button"
              onClick={display.exitAlwaysOn}
              className="ml-auto min-h-12 rounded-xl border-2 border-slate-300 bg-white px-4 text-lg font-bold text-slate-700"
            >
              常時表示を終了
            </button>
          )}
        </div>
        <main className="px-2 py-2 sm:px-4">{children}</main>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen bg-slate-50 text-slate-900"
      style={{ fontFamily: SCHEDULE_FONT_FAMILY }}
    >
      <header className="sticky top-0 z-30 border-b-2 border-sky-200 bg-white shadow-sm print:static">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2 px-3 py-3 sm:gap-3 sm:px-5">
          <Link
            href="/"
            className="inline-flex min-h-16 items-center rounded-xl border-2 border-slate-300 bg-white px-4 text-xl font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100"
          >
            ← トップ画面へ
          </Link>

          <nav className="order-last flex w-full flex-wrap gap-2 md:order-none md:w-auto" aria-label="スケジュール画面">
            {MAIN_TABS.map((tab) => {
              const active = tab.match(pathname);
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={active ? "page" : undefined}
                  className={`${NAV_BASE} ${
                    active
                      ? "bg-sky-800 text-white shadow"
                      : "bg-slate-200 text-slate-800 hover:bg-slate-300"
                  }`}
                >
                  {tab.label}
                </Link>
              );
            })}

            <button
              type="button"
              onClick={() => requestPaperScan()}
              disabled={!paperScanAvailable}
              title={
                paperScanAvailable
                  ? "紙の予定を読み取る"
                  : "今日の配置または月間予定の画面で利用できます"
              }
              className={`${NAV_BASE} gap-2 border-2 ${
                paperScanAvailable
                  ? "border-sky-700 bg-sky-50 text-sky-900 hover:bg-sky-100 active:bg-sky-200"
                  : "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
              }`}
            >
              <CameraNavIcon />
              紙スキャン
            </button>
          </nav>

          <button
            type="button"
            onClick={display.enterAlwaysOn}
            className="inline-flex min-h-16 items-center rounded-xl border-2 border-sky-700 bg-white px-4 text-xl font-bold text-sky-900 hover:bg-sky-50"
          >
            常時表示
          </button>

          <Link
            href="/schedule/business-days"
            aria-current={onBusinessDays ? "page" : undefined}
            className={`ml-auto inline-flex min-h-16 items-center rounded-xl border-2 px-4 text-xl font-bold ${
              onBusinessDays
                ? "border-sky-800 bg-sky-800 text-white shadow"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            営業日設定
          </Link>
          <Link
            href="/schedule/members"
            aria-current={onMembers ? "page" : undefined}
            className={`inline-flex min-h-16 items-center rounded-xl border-2 px-4 text-xl font-bold ${
              onMembers
                ? "border-sky-800 bg-sky-800 text-white shadow"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            社員マスタ
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-3 py-4 sm:px-5">{children}</main>
    </div>
  );
}
