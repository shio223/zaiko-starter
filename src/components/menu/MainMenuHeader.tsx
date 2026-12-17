"use client";

import { AdminLogoTap } from "@/components/admin/AdminLogoTap";

/** メインメニューのヘッダー部分（Access版のタイトルバー・ロゴ・オレンジ帯） */
export function MainMenuHeader() {
  return (
    <>
      <div className="menu-title-bar">在庫管理システム &lt;&lt;メインメニュー&gt;&gt;</div>

      <div className="menu-brand-header">
        <div className="menu-brand-left">
          <AdminLogoTap>
            <span className="menu-brand-zaiko">Zaiko＋</span>
          </AdminLogoTap>
        </div>
      </div>

      <div className="menu-sub-header">
        <span>在庫管理システム</span>
      </div>
    </>
  );
}
