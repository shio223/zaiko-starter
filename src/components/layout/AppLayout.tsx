"use client";

/** サブ画面共通レイアウト（親画面へ戻るボタン付き） */
import type { MouseEvent, ReactNode } from "react";
import Link from "next/link";
import { AccessButton } from "@/components/ui/AccessButton";

type AppLayoutProps = {
  children: ReactNode;
  showBackToMenu?: boolean;
  /** 明示した親画面。未指定時は在庫管理メインメニュー */
  backHref?: string;
  backLabel?: string;
  /** false を返すと遷移しない */
  confirmLeave?: () => boolean;
  /** 画面ごとのレイアウト。在庫リストの画面内スクロールに使う */
  className?: string;
};

export function AppLayout({
  children,
  showBackToMenu = true,
  backHref = "/menu",
  backLabel = "メインメニューへ",
  confirmLeave,
  className,
}: AppLayoutProps) {
  const handleBackClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (confirmLeave && !confirmLeave()) {
      event.preventDefault();
    }
  };

  return (
    <div className={className ? `app-layout ${className}` : "app-layout"}>
      <div className="app-layout-inner">
        {showBackToMenu && (
          <div className="mb-2">
            <Link href={backHref} onClick={handleBackClick}>
              <AccessButton variant="blue">{backLabel}</AccessButton>
            </Link>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
