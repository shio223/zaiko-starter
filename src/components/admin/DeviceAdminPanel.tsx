"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CompanyLogoMark } from "@/components/admin/AdminLogoTap";

type DeviceRow = {
  id: string;
  ownershipType: "personal" | "shared";
  externalLineNumber: string | null;
  deviceLabel: string;
  deviceType: string;
  status: "active" | "revoked";
  registeredAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  failedUnlockAttempts: number;
  requiresPassword: boolean;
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
  const [issueOpen, setIssueOpen] = useState(false);
  const [issued, setIssued] = useState<{
    id: string;
    code: string;
    expiresAt: string;
    claimPath: string;
  } | null>(null);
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
    if (!window.confirm("この端末の登録を解除しますか？\n解除後は業務データにアクセスできなくなります。")) {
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

  const rename = async (id: string, current: string) => {
    const next = window.prompt("管理用名称", current);
    if (next === null) return;
    setBusyId(id);
    const res = await fetch(`/api/admin/devices/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceLabel: next }),
    });
    setBusyId(null);
    if (!res.ok) {
      setError("名称の変更に失敗しました。");
      return;
    }
    await load();
  };

  if (!ready) {
    return (
      <div
        className="flex min-h-dvh items-center justify-center text-[#475569]"
        style={{ minHeight: "100dvh", background: "#f8fafc" }}
      >
        読み込み中…
      </div>
    );
  }

  return (
    <main
      className="mx-auto min-h-dvh max-w-5xl px-3 py-4 sm:px-6"
      style={{ fontFamily: "sans-serif", minHeight: "100dvh", background: "#f8fafc" }}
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

      <div className="mb-4">
        <button
          type="button"
          className="min-h-12 w-full rounded-xl bg-[#1e40af] text-base font-bold text-white sm:w-auto sm:px-6"
          onClick={() => {
            setIssued(null);
            setIssueOpen(true);
          }}
        >
          ＋ 新規端末登録
        </button>
      </div>

      {issueOpen && (
        <IssueCodePanel
          issued={issued}
          onIssued={setIssued}
          onClose={() => {
            setIssueOpen(false);
            setIssued(null);
          }}
        />
      )}

      <section className="flex flex-col gap-3">
        {devices.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[#cbd5e1] p-6 text-center text-[#64748b]">
            登録端末はまだありません。
          </p>
        ) : (
          devices.map((d) => {
            const title =
              d.ownershipType === "personal"
                ? d.externalLineNumber ?? "（外線なし）"
                : d.deviceLabel || "（名称なし）";
            return (
              <article
                key={d.id}
                className="rounded-xl border border-[#cbd5e1] bg-white p-4 shadow-sm"
              >
                <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-bold text-[#0f172a]">{title}</p>
                    <p className="text-sm text-[#64748b]">
                      {d.ownershipType === "personal" ? "個人端末" : "共用端末"} ／{" "}
                      {DEVICE_TYPE_LABEL[d.deviceType] ?? d.deviceType}
                    </p>
                  </div>
                  <StatusBadge status={d.status} requiresPassword={d.requiresPassword} />
                </div>
                <dl className="grid grid-cols-1 gap-1 text-sm text-[#334155] sm:grid-cols-2">
                  <div>初回登録: {formatDt(d.registeredAt)}</div>
                  <div>最終利用: {formatDt(d.lastUsedAt)}</div>
                  <div>有効期限: {formatDt(d.expiresAt)}</div>
                  <div>連続失敗: {d.failedUnlockAttempts} 回</div>
                  <div>
                    パスワード待ち: {d.requiresPassword ? "はい" : "いいえ"}
                  </div>
                </dl>
                {d.status === "active" && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
                      onClick={() => void rename(d.id, d.deviceLabel || title)}
                    >
                      名称変更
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

function IssueCodePanel({
  issued,
  onIssued,
  onClose,
}: {
  issued: { id: string; code: string; expiresAt: string; claimPath: string } | null;
  onIssued: (v: { id: string; code: string; expiresAt: string; claimPath: string }) => void;
  onClose: () => void;
}) {
  const [ownershipType, setOwnershipType] = useState<"personal" | "shared">("personal");
  const [externalLineNumber, setExternalLineNumber] = useState("");
  const [deviceLabel, setDeviceLabel] = useState("");
  const [deviceType, setDeviceType] = useState("smartphone");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/registration-codes", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownershipType,
          externalLineNumber:
            ownershipType === "personal" ? externalLineNumber : undefined,
          deviceLabel: ownershipType === "shared" ? deviceLabel : undefined,
          deviceType,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        id?: string;
        code?: string;
        expiresAt?: string;
        claimPath?: string;
      };
      if (!res.ok || !data.id || !data.code || !data.expiresAt || !data.claimPath) {
        setError(data.error ?? "発行に失敗しました。");
        setSubmitting(false);
        return;
      }
      onIssued({
        id: data.id,
        code: data.code,
        expiresAt: data.expiresAt,
        claimPath: data.claimPath,
      });
      setSubmitting(false);
    } catch {
      setError("通信エラーが発生しました。");
      setSubmitting(false);
    }
  };

  const revokeCode = async () => {
    if (!issued) return;
    await fetch(`/api/admin/registration-codes?id=${encodeURIComponent(issued.id)}`, {
      method: "DELETE",
      credentials: "include",
    });
    onClose();
  };

  const copyCode = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
    } catch {
      // ignore
    }
  };

  return (
    <section className="mb-4 rounded-xl border border-[#93c5fd] bg-[#eff6ff] p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-bold text-[#1e3a5f]">新規端末登録</h2>
        <button type="button" className="text-sm font-bold text-[#334155]" onClick={onClose}>
          閉じる
        </button>
      </div>

      {!issued ? (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-bold">利用区分</legend>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                checked={ownershipType === "personal"}
                onChange={() => setOwnershipType("personal")}
              />
              個人端末
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                checked={ownershipType === "shared"}
                onChange={() => setOwnershipType("shared")}
              />
              共用端末
            </label>
          </fieldset>
          {ownershipType === "personal" ? (
            <label className="flex flex-col gap-1 text-sm font-bold">
              外線番号
              <input
                className="min-h-11 rounded-lg border border-[#cbd5e1] px-3 font-normal"
                value={externalLineNumber}
                onChange={(e) => setExternalLineNumber(e.target.value)}
                required
              />
            </label>
          ) : (
            <label className="flex flex-col gap-1 text-sm font-bold">
              共用端末名称
              <input
                className="min-h-11 rounded-lg border border-[#cbd5e1] px-3 font-normal"
                value={deviceLabel}
                onChange={(e) => setDeviceLabel(e.target.value)}
                required
              />
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm font-bold">
            端末の種類
            <select
              className="min-h-11 rounded-lg border border-[#cbd5e1] px-3 font-normal"
              value={deviceType}
              onChange={(e) => setDeviceType(e.target.value)}
            >
              <option value="smartphone">スマートフォン</option>
              <option value="tablet">タブレット</option>
              <option value="pc">パソコン</option>
              <option value="other">その他</option>
            </select>
          </label>
          {error && <p className="text-sm font-bold text-[#b91c1c]">{error}</p>}
          <button
            type="submit"
            disabled={submitting}
            className="min-h-11 rounded-lg bg-[#1e40af] font-bold text-white disabled:opacity-60"
          >
            {submitting ? "発行中…" : "登録コードを発行"}
          </button>
        </form>
      ) : (
        <div className="flex flex-col items-center gap-3">
          <p className="text-sm text-[#334155]">登録用認証コード（有効期限 5 分・一回限り）</p>
          <p className="font-mono text-3xl font-bold tracking-widest text-[#0f172a]">
            {issued.code}
          </p>
          <p className="text-xs text-[#64748b]">
            有効期限: {formatDt(issued.expiresAt)}
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/admin/registration-codes/qr?claimId=${encodeURIComponent(issued.id)}`}
            alt="登録用QRコード"
            width={220}
            height={220}
            className="rounded-lg border border-[#cbd5e1] bg-white p-2"
          />
          <p className="max-w-sm text-center text-xs text-[#64748b]">
            QR は登録画面を開くためのものです。業務画面の解除には使えません。
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="min-h-10 rounded-lg bg-[#0f766e] px-4 text-sm font-bold text-white"
              onClick={() => void copyCode()}
            >
              コードをコピー
            </button>
            <button
              type="button"
              className="min-h-10 rounded-lg border border-[#dc2626] px-4 text-sm font-bold text-[#b91c1c]"
              onClick={() => void revokeCode()}
            >
              発行済みコードを無効化
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
