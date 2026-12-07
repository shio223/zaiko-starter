"use client";

import { useRouter } from "next/navigation";
import { useRef, type ReactNode } from "react";

const WINDOW_MS = 2000;
const REQUIRED_TAPS = 3;

type AdminLogoTapProps = {
  children: ReactNode;
  className?: string;
  /** 見た目用。説明や管理者ボタンにはしない */
  "aria-hidden"?: boolean;
};

/**
 * 会社ロゴを 2 秒以内に 3 回連続タップ／クリックすると管理者ログインへ。
 * 認証そのものではなく、隠し入口のみ。
 */
export function AdminLogoTap({ children, className }: AdminLogoTapProps) {
  const router = useRouter();
  const tapsRef = useRef<number[]>([]);

  const handlePointerUp = () => {
    const now = Date.now();
    const recent = tapsRef.current.filter((t) => now - t <= WINDOW_MS);
    recent.push(now);
    tapsRef.current = recent;
    if (recent.length >= REQUIRED_TAPS) {
      tapsRef.current = [];
      router.push("/admin/login");
    }
  };

  return (
    <button
      type="button"
      className={className}
      onPointerUp={handlePointerUp}
      aria-label="Zaiko STARTER"
      style={{
        background: "transparent",
        border: "none",
        padding: 0,
        margin: 0,
        cursor: "default",
        WebkitTapHighlightColor: "transparent",
      }}
    >
      {children}
    </button>
  );
}

/** 既存メニューと同系統の IS SYSTEMS ロゴ表示 */
export function CompanyLogoMark({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className="menu-is-logo"
      style={
        compact
          ? { transform: "scale(0.85)", transformOrigin: "center" }
          : undefined
      }
    >
      <span className="menu-is-icon">IS</span>
      <span className="menu-is-text">SYSTEMS</span>
    </div>
  );
}
