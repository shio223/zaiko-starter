"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CompanyLogoMark } from "@/components/admin/AdminLogoTap";
import {
  personKeyFromDeviceSync,
  personLabelFromDeviceSync,
} from "@/lib/device-auth/person-identity";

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
  revokedAt?: string | null;
  revokedReason?: string;
};

type Summary = {
  activeCount: number;
  personalCount: number;
  sharedCount: number;
};

type PersonGroup = {
  key: string;
  kind: "personal" | "shared";
  title: string;
  subtitle: string;
  freeNameCaution: boolean;
  devices: DeviceRow[];
  activeCount: number;
  revokedCount: number;
};

const DEVICE_TYPE_LABEL: Record<string, string> = {
  smartphone: "スマートフォン",
  tablet: "タブレット",
  pc: "パソコン",
  other: "その他",
};

function formatDt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("ja-JP", { hour12: false });
}

function buildGroups(devices: DeviceRow[]): PersonGroup[] {
  const personalMap = new Map<string, DeviceRow[]>();
  const shared: DeviceRow[] = [];

  for (const d of devices) {
    if (d.ownershipType === "shared") {
      shared.push(d);
      continue;
    }
    const syncDevice = {
      id: d.id,
      ownership_type: "personal" as const,
      external_line_number: d.externalLineNumber,
      registered_display_name: d.registeredDisplayName,
      device_label: d.deviceLabel,
      device_type: d.deviceType as "smartphone" | "tablet" | "pc" | "other",
      status: d.status,
      token_hash: "",
      failed_unlock_attempts: 0,
      locked_until: null,
      registered_at: d.registeredAt,
      registered_by: null,
      last_used_at: d.lastUsedAt,
      expires_at: d.expiresAt,
      revoked_at: null,
      revoked_by: null,
      revoked_reason: "",
      updated_at: d.registeredAt,
    };
    const key = personKeyFromDeviceSync(syncDevice) ?? `device:${d.id}`;
    const list = personalMap.get(key) ?? [];
    list.push(d);
    personalMap.set(key, list);
  }

  const personalGroups: PersonGroup[] = [...personalMap.entries()].map(
    ([key, list]) => {
      const sorted = [...list].sort((a, b) => {
        if (a.status !== b.status) return a.status === "active" ? -1 : 1;
        return b.registeredAt.localeCompare(a.registeredAt);
      });
      const head = sorted.find((x) => x.status === "active") ?? sorted[0]!;
      const line = head.externalLineNumber || "—";
      const freeNameCaution = line === "55";
      const title = personLabelFromDeviceSync({
        id: head.id,
        ownership_type: "personal",
        external_line_number: head.externalLineNumber,
        registered_display_name: head.registeredDisplayName,
        device_label: head.deviceLabel,
        device_type: head.deviceType as "smartphone" | "tablet" | "pc" | "other",
        status: head.status,
        token_hash: "",
        failed_unlock_attempts: 0,
        locked_until: null,
        registered_at: head.registeredAt,
        registered_by: null,
        last_used_at: head.lastUsedAt,
        expires_at: head.expiresAt,
        revoked_at: null,
        revoked_by: null,
        revoked_reason: "",
        updated_at: head.registeredAt,
      });
      const activeCount = sorted.filter((x) => x.status === "active").length;
      const revokedCount = sorted.length - activeCount;
      return {
        key,
        kind: "personal" as const,
        title,
        subtitle: freeNameCaution
          ? `内線 ${line}（手入力・端末単位）`
          : `内線 ${line}`,
        freeNameCaution,
        devices: sorted,
        activeCount,
        revokedCount,
      };
    }
  );

  personalGroups.sort((a, b) => a.title.localeCompare(b.title, "ja"));

  const sharedGroups: PersonGroup[] = shared
    .slice()
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "active" ? -1 : 1;
      return (a.deviceLabel || "").localeCompare(b.deviceLabel || "", "ja");
    })
    .map((d) => ({
      key: `shared:${d.id}`,
      kind: "shared" as const,
      title: d.deviceLabel.trim() || "（名称なし）",
      subtitle: "共用端末",
      freeNameCaution: false,
      devices: [d],
      activeCount: d.status === "active" ? 1 : 0,
      revokedCount: d.status === "revoked" ? 1 : 0,
    }));

  return [...personalGroups, ...sharedGroups];
}

export function DeviceAdminPanel() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const groups = useMemo(() => buildGroups(devices), [devices]);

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

  const toggle = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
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

  const personalGroupCount = groups.filter((g) => g.kind === "personal").length;
  const sharedGroupCount = groups.filter((g) => g.kind === "shared").length;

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
        <div className="flex flex-wrap gap-2">
          <a
            href="/admin/announcements"
            className="inline-flex min-h-10 items-center rounded-lg border border-[#1d4ed8] bg-[#eff6ff] px-3 text-sm font-bold text-[#1e3a8a]"
          >
            お知らせ配信
          </a>
          <button
            type="button"
            onClick={() => void logout()}
            className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold text-[#334155]"
          >
            ログアウト
          </button>
        </div>
      </header>

      {error && (
        <p className="mb-3 rounded-lg bg-[#fef2f2] px-3 py-2 text-sm font-bold text-[#b91c1c]">
          {error}
        </p>
      )}

      {summary && (
        <section className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <StatCard label="有効な登録端末" value={summary.activeCount} />
          <StatCard label="個人端末（有効）" value={summary.personalCount} />
          <StatCard label="共用端末（有効）" value={summary.sharedCount} />
          <StatCard label="社員グループ" value={personalGroupCount} />
        </section>
      )}

      <p className="mb-4 rounded-xl border border-[#cbd5e1] bg-white px-3 py-3 text-sm text-[#334155]">
        社員単位でまとめています（初期は折りたたみ）。内線55の手入力は同姓同名の可能性があるため端末ごとに分けています。共用端末は個人と別枠です。既存端末の自動削除・統合は行いません。
      </p>

      <section className="mb-6">
        <h2 className="mb-2 text-base font-bold text-[#1e3a5f]">
          個人（{personalGroupCount}）
        </h2>
        <div className="flex flex-col gap-2">
          {groups.filter((g) => g.kind === "personal").length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#cbd5e1] p-6 text-center text-[#64748b]">
              個人端末はありません。
            </p>
          ) : (
            groups
              .filter((g) => g.kind === "personal")
              .map((g) => (
                <PersonGroupCard
                  key={g.key}
                  group={g}
                  open={Boolean(expanded[g.key])}
                  onToggle={() => toggle(g.key)}
                  busyId={busyId}
                  onRename={rename}
                  onRevoke={revoke}
                  onResetPassword={resetPasswordGate}
                  onScheduleDisplay={setScheduleDisplay}
                  onForkliftLock={setForkliftLock}
                />
              ))
          )}
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-base font-bold text-[#1e3a5f]">
          共用端末（{sharedGroupCount}）
        </h2>
        <div className="flex flex-col gap-2">
          {groups.filter((g) => g.kind === "shared").length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#cbd5e1] p-6 text-center text-[#64748b]">
              共用端末はありません。
            </p>
          ) : (
            groups
              .filter((g) => g.kind === "shared")
              .map((g) => (
                <PersonGroupCard
                  key={g.key}
                  group={g}
                  open={Boolean(expanded[g.key])}
                  onToggle={() => toggle(g.key)}
                  busyId={busyId}
                  onRename={rename}
                  onRevoke={revoke}
                  onResetPassword={resetPasswordGate}
                  onScheduleDisplay={setScheduleDisplay}
                  onForkliftLock={setForkliftLock}
                />
              ))
          )}
        </div>
      </section>
    </main>
  );
}

function PersonGroupCard({
  group,
  open,
  onToggle,
  busyId,
  onRename,
  onRevoke,
  onResetPassword,
  onScheduleDisplay,
  onForkliftLock,
}: {
  group: PersonGroup;
  open: boolean;
  onToggle: () => void;
  busyId: string | null;
  onRename: (id: string, current: string) => void;
  onRevoke: (id: string) => void;
  onResetPassword: (id: string) => void;
  onScheduleDisplay: (id: string, enabled: boolean) => void;
  onForkliftLock: (id: string, enabled: boolean) => void;
}) {
  return (
    <article className="rounded-xl border border-[#cbd5e1] bg-white shadow-sm">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left"
        aria-expanded={open}
      >
        <div>
          <p className="text-lg font-bold text-[#0f172a]">{group.title}</p>
          <p className="text-sm text-[#64748b]">
            {group.subtitle}
            {group.freeNameCaution ? " ／ 氏名のみでは同一人物とみなしません" : ""}
          </p>
          <p className="mt-1 text-sm font-bold text-[#334155]">
            登録端末 {group.devices.length} 台
            （有効 {group.activeCount} / 解除済 {group.revokedCount}）
          </p>
        </div>
        <span className="mt-1 shrink-0 text-sm font-bold text-[#1e40af]">
          {open ? "閉じる ▲" : "詳細 ▼"}
        </span>
      </button>
      {open && (
        <div className="border-t border-[#e2e8f0] px-3 pb-3 pt-2">
          {group.devices.map((d) => (
            <DeviceDetail
              key={d.id}
              d={d}
              busyId={busyId}
              onRename={onRename}
              onRevoke={onRevoke}
              onResetPassword={onResetPassword}
              onScheduleDisplay={onScheduleDisplay}
              onForkliftLock={onForkliftLock}
            />
          ))}
        </div>
      )}
    </article>
  );
}

function DeviceDetail({
  d,
  busyId,
  onRename,
  onRevoke,
  onResetPassword,
  onScheduleDisplay,
  onForkliftLock,
}: {
  d: DeviceRow;
  busyId: string | null;
  onRename: (id: string, current: string) => void;
  onRevoke: (id: string) => void;
  onResetPassword: (id: string) => void;
  onScheduleDisplay: (id: string, enabled: boolean) => void;
  onForkliftLock: (id: string, enabled: boolean) => void;
}) {
  const managedName = d.deviceLabel.trim() || "（名称なし）";
  const forkliftOn = d.forkliftLockEnabled !== false;
  const isActive = d.status === "active";

  return (
    <div
      className={`mb-2 rounded-lg border px-3 py-3 ${
        isActive ? "border-[#cbd5e1] bg-[#f8fafc]" : "border-[#fecaca] bg-[#fef2f2]"
      }`}
    >
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-bold text-[#0f172a]">{managedName}</p>
          <p className="text-sm text-[#64748b]">
            {DEVICE_TYPE_LABEL[d.deviceType] ?? d.deviceType}
            {d.scheduleDisplay ? " ／ 閲覧専用" : ""}
            {!forkliftOn ? " ／ ロックOFF" : ""}
          </p>
        </div>
        <StatusBadge status={d.status} requiresPassword={d.requiresPassword} />
      </div>
      <dl className="grid grid-cols-1 gap-1 text-sm text-[#334155] sm:grid-cols-2">
        <div>端末ID: {d.id}</div>
        <div>管理用名称: {managedName}</div>
        {d.ownershipType === "personal" && (
          <>
            <div>内線: {d.externalLineNumber || "—"}</div>
            <div>登録時氏名: {d.registeredDisplayName || "—"}</div>
          </>
        )}
        <div>初回登録: {formatDt(d.registeredAt)}</div>
        <div>最終利用: {formatDt(d.lastUsedAt)}</div>
        <div>有効期限: {formatDt(d.expiresAt)}</div>
        <div>閲覧専用: {d.scheduleDisplay ? "はい" : "いいえ"}</div>
        <div>フォークリフトロック: {forkliftOn ? "ON" : "OFF"}</div>
        {!isActive && (
          <>
            <div>解除日時: {formatDt(d.revokedAt)}</div>
            <div>解除理由: {d.revokedReason || "—"}</div>
          </>
        )}
      </dl>
      {isActive && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busyId === d.id}
            className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
            onClick={() => void onRename(d.id, d.deviceLabel)}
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
            onClick={() => void onForkliftLock(d.id, !forkliftOn)}
          >
            {forkliftOn ? "フォークリフトロックをOFF" : "フォークリフトロックをON"}
          </button>
          <button
            type="button"
            disabled={busyId === d.id}
            className="min-h-10 rounded-lg border border-[#1d4ed8] bg-[#eff6ff] px-3 text-sm font-bold text-[#1e3a8a]"
            onClick={() => void onScheduleDisplay(d.id, !d.scheduleDisplay)}
          >
            {d.scheduleDisplay ? "閲覧専用を解除" : "閲覧専用にする"}
          </button>
          {d.requiresPassword && (
            <button
              type="button"
              disabled={busyId === d.id}
              className="min-h-10 rounded-lg border border-[#ca8a04] bg-[#fefce8] px-3 text-sm font-bold text-[#854d0e]"
              onClick={() => void onResetPassword(d.id)}
            >
              パスワード待ち解除
            </button>
          )}
          <button
            type="button"
            disabled={busyId === d.id}
            className="min-h-10 rounded-lg border border-[#dc2626] bg-[#fef2f2] px-3 text-sm font-bold text-[#b91c1c]"
            onClick={() => void onRevoke(d.id)}
          >
            登録解除
          </button>
        </div>
      )}
    </div>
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
