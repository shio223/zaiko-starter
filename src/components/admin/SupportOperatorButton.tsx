"use client";

import { useEffect, useState } from "react";

let loading: Promise<Set<string>> | null = null;

function loadIds(): Promise<Set<string>> {
  if (!loading) {
    loading = fetch("/api/admin/support-chat/operators", { credentials: "include", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : { deviceIds: [] }))
      .then((body: { deviceIds?: string[] }) => new Set(body.deviceIds ?? []))
      .catch(() => new Set<string>());
  }
  return loading;
}

/** 管理者が端末IDへSE権限を付ける。誰を付けるかはここでは決めない。 */
export function SupportOperatorButton({ deviceId, disabled }: { deviceId: string; disabled?: boolean }) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    void loadIds().then((ids) => setOn(ids.has(deviceId)));
  }, [deviceId]);

  return (
    <button
      type="button"
      disabled={disabled || busy}
      className="min-h-10 rounded-lg border border-[#166534] bg-[#f0fdf4] px-3 text-sm font-bold text-[#14532d] disabled:opacity-50"
      onClick={() => {
        const next = !on;
        setBusy(true);
        setNote("");
        void fetch("/api/admin/support-chat/operators", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceId, enabled: next }),
        })
          .then(async (res) => {
            const body = (await res.json()) as { error?: string };
            if (!res.ok) {
              setNote(body.error || "保存できませんでした。");
              return;
            }
            loading = null;
            setOn(next);
          })
          .catch(() => setNote("保存できませんでした。"))
          .then(() => setBusy(false));
      }}
    >
      {on ? "SE権限を外す" : "SE権限を付ける"}
      {note ? `（${note}）` : ""}
    </button>
  );
}
