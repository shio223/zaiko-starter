"use client";

import { useState } from "react";
import { useAuthLock } from "@/components/auth/AuthLockProvider";

/** 業務画面用の手動ロック（控えめ） */
export function ManualLockButton({ className = "" }: { className?: string }) {
  const { lockNow, isUnlocked, scheduleDisplay, forkliftLockEnabled } = useAuthLock();
  const [busy, setBusy] = useState(false);

  // 閲覧専用・ロックOFF端末では手動ロックを出さない
  if (!isUnlocked || scheduleDisplay || !forkliftLockEnabled) return null;

  return (
    <button
      type="button"
      className={className || "top-choice-logout"}
      disabled={busy}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        await lockNow();
        setBusy(false);
      }}
    >
      {busy ? "ロック中…" : "ロック"}
    </button>
  );
}
