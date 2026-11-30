"use client";

import { useEffect } from "react";

type ScanCompletedToastProps = {
  count: number;
  onDismiss: () => void;
};

/** 紙スキャンの用紙をすべて登録して画面を閉じたあとの「登録しました」表示（レイアウトは動かさない） */
export function ScanCompletedToast({ count, onDismiss }: ScanCompletedToastProps) {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, 8000);
    return () => window.clearTimeout(timer);
  }, [onDismiss]);

  return (
    <div
      role="status"
      className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-4 rounded-2xl bg-emerald-700 px-6 py-4 text-xl font-bold text-white shadow-xl"
    >
      <span>✓ 紙スキャンの予定を {count}件 登録しました</span>
      <button
        type="button"
        onClick={onDismiss}
        className="min-h-12 rounded-lg border-2 border-white/70 px-3 text-lg hover:bg-emerald-800"
      >
        閉じる
      </button>
    </div>
  );
}
