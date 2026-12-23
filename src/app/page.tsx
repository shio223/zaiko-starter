/**
 * 共通トップ画面：「在庫管理」か「スケジュール管理」を選ぶ
 * 在庫管理 → /menu（既存の在庫メインメニュー）
 * スケジュール管理 → /schedule（今日の配置）
 */
import Link from "next/link";
import { AdminLogoTap } from "@/components/admin/AdminLogoTap";
import { LogoutButton } from "@/components/auth/LogoutButton";
import { ManualLockButton } from "@/components/auth/ManualLockButton";
import { PrefetchScheduleOnMount } from "@/components/schedule/PrefetchScheduleOnMount";

const TOP_FONT_FAMILY =
  '"Hiragino Kaku Gothic ProN", "Hiragino Sans", "Meiryo", "Yu Gothic UI", sans-serif';

function BoxIcon() {
  return (
    <svg
      viewBox="0 0 48 48"
      width={52}
      height={52}
      aria-hidden="true"
      className="top-choice-icon top-choice-icon-inventory"
    >
      <path
        d="M24 4 6 13v22l18 9 18-9V13L24 4Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path
        d="M6 13l18 9 18-9M24 22v22"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RecordsIcon() {
  return (
    <svg
      viewBox="0 0 48 48"
      width={52}
      height={52}
      aria-hidden="true"
      className="top-choice-icon top-choice-icon-records"
    >
      <rect x="8" y="6" width="32" height="36" rx="3" fill="none" stroke="currentColor" strokeWidth="3" />
      <path d="M14 16h20M14 24h20M14 32h12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function CalendarIcon() {
  return (
    <svg
      viewBox="0 0 48 48"
      width={52}
      height={52}
      aria-hidden="true"
      className="top-choice-icon top-choice-icon-schedule"
    >
      <rect
        x="5"
        y="9"
        width="38"
        height="34"
        rx="4"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
      />
      <path
        d="M5 19h38M15 4v10M33 4v10"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M13 27h6M21 27h6M29 27h6M13 35h6M21 35h6"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function TopPage() {
  return (
    <main className="top-choice-page" style={{ fontFamily: TOP_FONT_FAMILY }}>
      <PrefetchScheduleOnMount />
      <div className="top-choice-inner">
        <header className="top-choice-header">
          <div className="top-choice-header-row">
            <AdminLogoTap className="flex items-center gap-2">
              <p className="top-choice-brand">Zaiko＋</p>
            </AdminLogoTap>
            <div className="flex items-center gap-2">
              <ManualLockButton />
              <LogoutButton />
            </div>
          </div>
          <h1 className="top-choice-title">業務管理システム</h1>
          <p className="top-choice-subtitle">使う業務を選んでください</p>
        </header>

        <div className="top-choice-grid">
          <Link href="/menu" className="top-choice-card top-choice-card-inventory">
            <span className="top-choice-icon-wrap top-choice-icon-wrap-inventory">
              <BoxIcon />
            </span>
            <span className="top-choice-card-title">在庫管理</span>
            <span className="top-choice-card-desc">在庫確認・入出庫管理</span>
          </Link>

          <Link
            href="/schedule"
            className="top-choice-card top-choice-card-schedule"
          >
            <span className="top-choice-icon-wrap top-choice-icon-wrap-schedule">
              <CalendarIcon />
            </span>
            <span className="top-choice-card-title">スケジュール管理</span>
            <span className="top-choice-card-desc">今日の配置・月間予定</span>
          </Link>

          <Link href="/service-records" className="top-choice-card top-choice-card-records">
            <span className="top-choice-icon-wrap top-choice-icon-wrap-records">
              <RecordsIcon />
            </span>
            <span className="top-choice-card-title">サービス実績</span>
            <span className="top-choice-card-desc">月ごとの作業実績</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
