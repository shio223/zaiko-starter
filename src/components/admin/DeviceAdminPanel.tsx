"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CompanyLogoMark } from "@/components/admin/AdminLogoTap";

type DeviceRow = {
  id: string;
  ownershipType: "personal" | "shared";
  externalLineNumber: string | null;
  registeredDisplayName: string;
  deviceLabel: string;
  deviceType: string;
  status: "active" | "revoked";
  registeredAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  failedUnlockAttempts: number;
  requiresPassword: boolean;
  scheduleDisplay?: boolean;
  /** 省略時は true（ロックあり）扱い */
  forkliftLockEnabled?: boolean;
};

type Summary = {
  activeCount: number;
  personalCount: number;
  sharedCount: number;
};

const DEVICE_TYPE_LABEL: Record<string, string> = {
  smartphone: "スマートフォン",
  tablet: "タブレット",
  pc: "パソコン",
  other: "その他",
};

function formatDt(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("ja-JP", { hour12: false });
}

export function DeviceAdminPanel() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const session = await fetch("/api/admin/session", {
        credentials: "include",
        cache: "no-store",
      });
      if (!session.ok) {
        setReady(true);
        router.replace("/admin/login");
        return;
      }
      const res = await fetch("/api/admin/devices", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) {
        setError("端末一覧を取得できませんでした。");
        setReady(true);
        return;
      }
      const data = (await res.json()) as { summary: Summary; devices: DeviceRow[] };
      setSummary(data.summary);
      setDevices(data.devices);
      setError(null);
      setReady(true);
    } catch {
      setError("端末一覧を取得できませんでした。");
      setReady(true);
    }
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    const failSafe = window.setTimeout(() => {
      if (!cancelled) setReady(true);
    }, 2500);
    void (async () => {
      await load();
      if (!cancelled) window.clearTimeout(failSafe);
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(failSafe);
    };
  }, [load]);

  const logout = async () => {
    await fetch("/api/admin/logout", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    });
    router.replace("/admin/login");
  };

  const revoke = async (id: string) => {
    if (
      !window.confirm(
        "この端末の登録を解除しますか？\n解除後は業務データにアクセスできなくなります。"
      )
    ) {
      return;
    }
    setBusyId(id);
    const res = await fetch(`/api/admin/devices/${id}`, {
      method: "DELETE",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "管理者による登録解除" }),
    });
    setBusyId(null);
    if (!res.ok) {
      setError("登録解除に失敗しました。");
      return;
    }
    await load();
  };

  const resetPasswordGate = async (id: string) => {
    setBusyId(id);
    const res = await fetch(`/api/admin/devices/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resetPasswordUnlock: true }),
    });
    setBusyId(null);
    if (!res.ok) {
      setError("リセットに失敗しました。");
      return;
    }
    await load();
  };

  const setScheduleDisplay = async (id: string, enabled: boolean) => {
    setBusyId(id);
    const res = await fetch(`/api/admin/devices/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduleDisplay: enabled }),
    });
    setBusyId(null);
    if (!res.ok) {
      setError(enabled ? "閲覧専用端末の指定に失敗しました。" : "閲覧専用指定の解除に失敗しました。");
      return;
    }
    await load();
  };

  const setForkliftLock = async (id: string, enabled: boolean) => {
    setBusyId(id);
    setDevices((list) =>
      list.map((row) => (row.id === id ? { ...row, forkliftLockEnabled: enabled } : row))
    );
    const res = await fetch(`/api/admin/devices/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ forkliftLockEnabled: enabled }),
    });
    setBusyId(null);
    if (!res.ok) {
      setError(
        enabled
          ? "フォークリフトロックの有効化に失敗しました。"
          : "フォークリフトロックの無効化に失敗しました。"
      );
      await load();
      return;
    }
    const body = (await res.json()) as { forkliftLockEnabled?: boolean };
    if (typeof body.forkliftLockEnabled === "boolean") {
      setDevices((list) =>
        list.map((row) =>
          row.id === id ? { ...row, forkliftLockEnabled: body.forkliftLockEnabled } : row
        )
      );
    }
    setError(null);
  };

  const rename = async (id: string, current: string) => {
    const next = window.prompt("管理用名称（端末の表示名）", current);
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed) {
      setError("名称を入力してください。");
      return;
    }
    setBusyId(id);
    // 一覧へ即時反映（保存失敗時は再読込で戻す）
    setDevices((list) =>
      list.map((row) => (row.id === id ? { ...row, deviceLabel: trimmed } : row))
    );
    const res = await fetch(`/api/admin/devices/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceLabel: trimmed }),
    });
    setBusyId(null);
    if (!res.ok) {
      setError("名称の変更に失敗しました。");
      await load();
      return;
    }
    const body = (await res.json()) as { deviceLabel?: string };
    if (typeof body.deviceLabel === "string") {
      setDevices((list) =>
        list.map((row) =>
          row.id === id ? { ...row, deviceLabel: body.deviceLabel as string } : row
        )
      );
    }
    setError(null);
  };

  if (!ready) {
    return (
      <div
        className="flex min-h-screen-safe items-center justify-center text-[#475569]"
        style={{ minHeight: "100vh", background: "#f8fafc" }}
      >
        読み込み中…
      </div>
    );
  }

  return (
    <main
      className="mx-auto min-h-screen-safe max-w-5xl px-3 py-4 sm:px-6"
      style={{ fontFamily: "sans-serif", minHeight: "100vh", background: "#f8fafc" }}
    >
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#cbd5e1] pb-3">
        <div className="flex items-center gap-3">
          <CompanyLogoMark compact />
          <div>
            <h1 className="text-xl font-bold text-[#1e3a5f] sm:text-2xl">端末管理</h1>
            <p className="text-xs text-[#64748b]">管理者専用</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold text-[#334155]"
        >
          ログアウト
        </button>
      </header>

      {error && (
        <p className="mb-3 rounded-lg bg-[#fef2f2] px-3 py-2 text-sm font-bold text-[#b91c1c]">
          {error}
        </p>
      )}

      {summary && (
        <section className="mb-4 grid grid-cols-3 gap-2">
          <StatCard label="有効な登録端末" value={summary.activeCount} />
          <StatCard label="個人端末" value={summary.personalCount} />
          <StatCard label="共用端末" value={summary.sharedCount} />
        </section>
      )}

      <p className="mb-4 rounded-xl border border-[#cbd5e1] bg-white px-3 py-3 text-sm text-[#334155]">
        新規端末の登録は各端末の初回画面から行います。共通の登録用認証コードを入力してください（都度発行・QR
        は廃止済み）。不正な端末は下の一覧から登録解除できます。
      </p>

      <section className="flex flex-col gap-3">
        {devices.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[#cbd5e1] p-6 text-center text-[#64748b]">
            登録端末はまだありません。
          </p>
        ) : (
          devices.map((d) => {
            // 管理用名称は deviceLabel を正とする（内線マスタ氏名 registeredDisplayName と混同しない）
            const managedName = d.deviceLabel.trim() || "（名称なし）";
            const forkliftOn = d.forkliftLockEnabled !== false;
            return (
              <article
                key={d.id}
                className="rounded-xl border border-[#cbd5e1] bg-white p-4 shadow-sm"
              >
                <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-bold text-[#0f172a]">{managedName}</p>
                    <p className="text-sm text-[#64748b]">
                      {d.ownershipType === "personal" ? "個人端末" : "共用端末"}
                      {d.scheduleDisplay ? " ／ 閲覧専用" : ""}
                      {!forkliftOn ? " ／ ロックOFF" : ""} ／{" "}
                      {DEVICE_TYPE_LABEL[d.deviceType] ?? d.deviceType}
                    </p>
                  </div>
                  <StatusBadge status={d.status} requiresPassword={d.requiresPassword} />
                </div>
                <dl className="grid grid-cols-1 gap-1 text-sm text-[#334155] sm:grid-cols-2">
                  {d.ownershipType === "personal" && (
                    <>
                      <div>内線: {d.externalLineNumber || "—"}</div>
                      <div>内線マスタ氏名: {d.registeredDisplayName || "—"}</div>
                    </>
                  )}
                  <div>管理用名称: {managedName}</div>
                  <div>初回登録: {formatDt(d.registeredAt)}</div>
                  <div>最終利用: {formatDt(d.lastUsedAt)}</div>
                  <div>有効期限: {formatDt(d.expiresAt)}</div>
                  <div>連続失敗: {d.failedUnlockAttempts} 回</div>
                  <div>パスワード待ち: {d.requiresPassword ? "はい" : "いいえ"}</div>
                  <div>閲覧専用: {d.scheduleDisplay ? "はい" : "いいえ"}</div>
                  <div>フォークリフトロック: {forkliftOn ? "ON" : "OFF"}</div>
                </dl>
                {d.status === "active" && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
                      onClick={() => void rename(d.id, d.deviceLabel)}
                    >
                      名称変更
                    </button>
                    <button
                      type="button"
                      disabled={busyId === d.id || d.scheduleDisplay}
                      title={
                        d.scheduleDisplay
                          ? "閲覧専用端末は別のロック省略仕様のため、ここでは変更しません"
                          : undefined
                      }
                      className="min-h-10 rounded-lg border border-[#0f766e] bg-[#f0fdfa] px-3 text-sm font-bold text-[#115e59] disabled:cursor-not-allowed disabled:opacity-50"
                      onClick={() => void setForkliftLock(d.id, !forkliftOn)}
                    >
                      {forkliftOn ? "フォークリフトロックをOFF" : "フォークリフトロックをON"}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      className="min-h-10 rounded-lg border border-[#1d4ed8] bg-[#eff6ff] px-3 text-sm font-bold text-[#1e3a8a]"
                      onClick={() => void setScheduleDisplay(d.id, !d.scheduleDisplay)}
                    >
                      {d.scheduleDisplay ? "閲覧専用を解除" : "閲覧専用にする"}
                    </button>
                    {d.requiresPassword && (
                      <button
                        type="button"
                        disabled={busyId === d.id}
                        className="min-h-10 rounded-lg border border-[#ca8a04] bg-[#fefce8] px-3 text-sm font-bold text-[#854d0e]"
                        onClick={() => void resetPasswordGate(d.id)}
                      >
                        パスワード待ち解除
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      className="min-h-10 rounded-lg border border-[#dc2626] bg-[#fef2f2] px-3 text-sm font-bold text-[#b91c1c]"
                      onClick={() => void revoke(d.id)}
                    >
                      登録解除
                    </button>
                  </div>
                )}
              </article>
            );
          })
        )}
      </section>
    </main>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-[#cbd5e1] bg-white px-2 py-3 text-center shadow-sm">
      <p className="text-2xl font-bold text-[#1e40af]">{value}</p>
      <p className="text-[11px] font-bold text-[#64748b] sm:text-xs">{label}</p>
    </div>
  );
}

function StatusBadge({
  status,
  requiresPassword,
}: {
  status: string;
  requiresPassword: boolean;
}) {
  if (status === "revoked") {
    return (
      <span className="rounded-full bg-[#fee2e2] px-3 py-1 text-xs font-bold text-[#b91c1c]">
        解除済み
      </span>
    );
  }
  if (requiresPassword) {
    return (
      <span className="rounded-full bg-[#fef3c7] px-3 py-1 text-xs font-bold text-[#92400e]">
        パスワード待ち
      </span>
    );
  }
  return (
    <span className="rounded-full bg-[#dcfce7] px-3 py-1 text-xs font-bold text-[#166534]">
      有効
    </span>
  );
}
