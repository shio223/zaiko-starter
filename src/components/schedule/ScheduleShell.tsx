"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { requestPaperScan } from "@/lib/utils/paper-scan-bridge";
import { useAuthLock } from "@/components/auth/AuthLockProvider";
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

/**
 * スマホ（〜767px）は必ず横一列・折り返しなし。
 * min-height は px 固定（ブラウザの文字拡大で rem が膨らんでも折返しにくくする）。
 * 大きなサイズは md（768px〜＝iPad/PC）から。
 */
const UTIL_BTN =
  "inline-flex h-[28px] min-h-[28px] min-w-0 flex-1 items-center justify-center overflow-hidden whitespace-nowrap rounded border px-0.5 text-[9px] font-bold leading-none md:h-auto md:min-h-12 md:rounded-xl md:border-2 md:px-2 md:text-sm lg:min-h-16 lg:px-4 lg:text-xl";

const TAB_BTN =
  "inline-flex h-[28px] min-h-[28px] min-w-0 flex-1 items-center justify-center gap-0.5 overflow-hidden whitespace-nowrap rounded px-0.5 text-[9px] font-bold leading-none md:h-auto md:min-h-12 md:rounded-xl md:px-2 md:text-sm lg:min-h-16 lg:px-4 lg:text-2xl";

function CameraNavIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-3 w-3 shrink-0 md:h-5 md:w-5 lg:h-7 lg:w-7">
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

function StatusLine({
  lastUpdatedAt,
  connection,
}: {
  lastUpdatedAt: number | null;
  connection: "online" | "offline" | "reconnecting";
}) {
  if (connection === "online" && !lastUpdatedAt) return null;
  return (
    <p className="mt-0 truncate px-0.5 text-[9px] leading-tight text-slate-600 md:mt-1 md:text-sm">
      最終更新 {formatUpdatedAt(lastUpdatedAt)}
      {connection !== "online" ? (
        <span className="ml-1 font-bold text-amber-800 md:ml-2">
          · {connectionLabel(connection)}
          <span className="hidden md:inline">（表示は最終取得の内容）</span>
        </span>
      ) : null}
    </p>
  );
}

type DisplayState = ReturnType<typeof useScheduleDisplay>;

/** 閲覧専用端末向けの枠（今日の配置 / 月間予定のみ） */
function LockedDisplayShell({
  children,
  pathname,
  tabHref,
  display,
}: {
  children: ReactNode;
  pathname: string;
  tabHref: (href: string) => string;
  display: DisplayState;
}) {
  const { deviceLabel } = useAuthLock();
  return (
    <div
      className="fixed inset-0 z-40 overflow-auto bg-slate-50 text-slate-900"
      style={{ fontFamily: SCHEDULE_FONT_FAMILY }}
    >
      <div className="border-b border-sky-200 bg-white px-1 py-0.5 md:px-3 md:py-2">
        <div className="flex w-full flex-nowrap items-stretch gap-0.5 md:gap-2" aria-label="閲覧画面">
          {MAIN_TABS.map((tab) => {
            const active = tab.match(pathname);
            return (
              <Link
                key={tab.href}
                href={tabHref(tab.href)}
                aria-current={active ? "page" : undefined}
                className={`${TAB_BTN} ${
                  active
                    ? "bg-sky-800 text-white shadow"
                    : "bg-slate-200 text-slate-800 hover:bg-slate-300"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </div>
        <div className="mt-0.5 flex flex-nowrap items-center gap-1.5 overflow-hidden px-0.5 md:mt-1 md:gap-2">
          <span className="shrink-0 rounded bg-slate-200 px-1 py-px text-[9px] font-bold text-slate-700 md:px-1.5 md:py-0.5 md:text-sm">
            閲覧専用
          </span>
          {deviceLabel ? (
            <span className="min-w-0 truncate text-[9px] font-bold text-slate-600 md:text-sm">
              {deviceLabel}
            </span>
          ) : null}
          <StatusLine lastUpdatedAt={display.lastUpdatedAt} connection={display.connection} />
        </div>
      </div>
      <main className="px-1 py-1 md:px-4 md:py-2">{children}</main>
    </div>
  );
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
    void import("@/lib/schedule/prefetch-schedule").then((mod) => {
      void mod.prefetchTodaySchedule();
    });
  }, [router]);
  const onMembers = pathname === "/schedule/members";
  const onBusinessDays = pathname === "/schedule/business-days";
  const paperScanAvailable =
    !display.readOnly && (pathname === "/schedule" || pathname === "/schedule/month");

  const lockedQuery = display.lockedDisplay ? "display=always" : "";
  const tabHref = (href: string) => {
    if (!lockedQuery) return href;
    return href.includes("?") ? `${href}&${lockedQuery}` : `${href}?${lockedQuery}`;
  };

  // 閲覧専用端末: 今日の配置 / 月間予定のみ切替
  if (display.lockedDisplay) {
    return (
      <LockedDisplayShell pathname={pathname} tabHref={tabHref} display={display}>
        {children}
      </LockedDisplayShell>
    );
  }

  // 事務所の常時表示（手動）: 既存の見やすさを維持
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
          <button
            type="button"
            onClick={display.exitAlwaysOn}
            className="ml-auto min-h-12 rounded-xl border-2 border-slate-300 bg-white px-4 text-lg font-bold text-slate-700"
          >
            常時表示を終了
          </button>
        </div>
        <main className="px-1 py-1 sm:px-4 sm:py-2">{children}</main>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen bg-slate-50 text-slate-900"
      style={{ fontFamily: SCHEDULE_FONT_FAMILY }}
    >
      <header className="sticky top-0 z-30 border-b border-sky-200 bg-white shadow-sm md:border-b-2 print:static">
        <div className="mx-auto max-w-[1600px] px-1 py-0.5 md:px-3 md:py-2 lg:px-5 lg:py-3">
          <div className="flex w-full flex-nowrap items-stretch gap-0.5 md:gap-2" role="navigation" aria-label="スケジュール共通">
            <Link
              href="/"
              className={`${UTIL_BTN} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}
            >
              ←トップ
            </Link>
            <button
              type="button"
              onClick={display.enterAlwaysOn}
              className={`${UTIL_BTN} border-sky-700 bg-white text-sky-900 hover:bg-sky-50`}
            >
              常時表示
            </button>
            <Link
              href="/schedule/business-days"
              aria-current={onBusinessDays ? "page" : undefined}
              className={`${UTIL_BTN} ${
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
              className={`${UTIL_BTN} ${
                onMembers
                  ? "border-sky-800 bg-sky-800 text-white shadow"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              社員マスタ
            </Link>
          </div>

          <div className="mt-0.5 flex w-full flex-nowrap items-stretch gap-0.5 md:mt-2 md:gap-2" aria-label="スケジュール画面">
            {MAIN_TABS.map((tab) => {
              const active = tab.match(pathname);
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={active ? "page" : undefined}
                  className={`${TAB_BTN} ${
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
              className={`${TAB_BTN} border ${
                paperScanAvailable
                  ? "border-sky-700 bg-sky-50 text-sky-900 hover:bg-sky-100"
                  : "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
              } md:border-2`}
            >
              <CameraNavIcon />
              <span>紙スキャン</span>
            </button>
          </div>

          <StatusLine lastUpdatedAt={display.lastUpdatedAt} connection={display.connection} />
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-1 py-1.5 md:px-5 md:py-4">{children}</main>
    </div>
  );
}
