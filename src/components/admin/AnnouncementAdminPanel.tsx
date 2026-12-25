"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CompanyLogoMark } from "@/components/admin/AdminLogoTap";
import {
  endAdminSession,
  isBackForwardNavigation,
  watchAdminPageRestore,
} from "@/components/admin/admin-logout";

type ListItem = {
  id: string;
  title: string;
  body: string;
  targetMode: string;
  expiresAt: string | null;
  status: "active" | "stopped";
  stoppedAt: string | null;
  createdAt: string;
  targetCount: number;
  ackedCount: number;
  unackedCount: number;
};

type PersonOpt = {
  personKey: string;
  label: string;
  line: string;
  deviceCount: number;
  freeName: boolean;
};

type DeviceOpt = {
  id: string;
  label: string;
  ownershipType: "personal" | "shared";
  deviceType: string;
  personKey: string | null;
};

type Detail = {
  id: string;
  title: string;
  body: string;
  targetMode: string;
  expiresAt: string | null;
  status: string;
  createdAt: string;
  targetCount: number;
  ackedCount: number;
  unackedCount: number;
  recipients: Array<{
    kind: "person" | "device";
    key: string;
    label: string;
    acked: boolean;
    ackedAt: string | null;
    displayName: string | null;
  }>;
};

function personChoiceLabel(person: PersonOpt, sameNameCount: number): string {
  if (sameNameCount < 2) return person.label;
  if (person.freeName) {
    const raw = person.personKey.startsWith("device:")
      ? person.personKey.slice("device:".length)
      : person.personKey;
    return `${person.label}（${raw.slice(0, 8)}）`;
  }
  return `${person.label}（内線${person.line}）`;
}

function sharedChoiceLabel(device: DeviceOpt, sameNameCount: number): string {
  if (sameNameCount < 2) return device.label;
  return `${device.label}（${device.id.slice(0, 8)}）`;
}

function countByLabel(labels: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const label of labels) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return counts;
}

function formatDt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("ja-JP", { hour12: false });
}

export function AnnouncementAdminPanel() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [list, setList] = useState<ListItem[]>([]);
  const [persons, setPersons] = useState<PersonOpt[]>([]);
  const [devices, setDevices] = useState<DeviceOpt[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [expiresLocal, setExpiresLocal] = useState("");
  const [targetAll, setTargetAll] = useState(true);
  const [selectedPersons, setSelectedPersons] = useState<string[]>([]);
  const [selectedDevices, setSelectedDevices] = useState<string[]>([]);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);

  const load = useCallback(async () => {
    try {
      const session = await fetch("/api/admin/session", {
        credentials: "include",
        cache: "no-store",
      });
      if (!session.ok) {
        if (isBackForwardNavigation()) {
          window.location.replace("/");
          return;
        }
        setReady(true);
        router.replace("/admin/login");
        return;
      }
      const [listRes, targetsRes] = await Promise.all([
        fetch("/api/admin/announcements", { credentials: "include", cache: "no-store" }),
        fetch("/api/admin/announcements/targets", {
          credentials: "include",
          cache: "no-store",
        }),
      ]);
      if (!listRes.ok || !targetsRes.ok) {
        setError("お知らせデータを取得できませんでした（マイグレーション未適用の可能性）。");
        setReady(true);
        return;
      }
      const listData = (await listRes.json()) as { announcements: ListItem[] };
      const targetsData = (await targetsRes.json()) as {
        persons: PersonOpt[];
        devices: DeviceOpt[];
      };
      const nextPersons = targetsData.persons ?? [];
      const nextDevices = (targetsData.devices ?? []).filter(
        (device) => device.ownershipType === "shared"
      );
      setList(listData.announcements ?? []);
      setPersons(nextPersons);
      setDevices(nextDevices);
      setSelectedPersons((prev) =>
        prev.filter((key) => nextPersons.some((person) => person.personKey === key))
      );
      setSelectedDevices((prev) =>
        prev.filter((id) => nextDevices.some((device) => device.id === id))
      );
      setError(null);
      setReady(true);
    } catch {
      setError("お知らせデータを取得できませんでした。");
      setReady(true);
    }
  }, [router]);

  useEffect(() => {
    void load();
    return watchAdminPageRestore(() => {
      void load();
    });
  }, [load]);

  useEffect(() => {
    const onFocus = () => {
      void load();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  const personNameCounts = useMemo(
    () => countByLabel(persons.map((person) => person.label)),
    [persons]
  );
  const sharedNameCounts = useMemo(
    () => countByLabel(devices.map((device) => device.label)),
    [devices]
  );
  const selectedPersonLabels = useMemo(
    () =>
      persons
        .filter((person) => selectedPersons.indexOf(person.personKey) >= 0)
        .map((person) => personChoiceLabel(person, personNameCounts.get(person.label) ?? 1)),
    [persons, selectedPersons, personNameCounts]
  );
  const selectedDeviceLabels = useMemo(
    () =>
      devices
        .filter((device) => selectedDevices.indexOf(device.id) >= 0)
        .map((device) => sharedChoiceLabel(device, sharedNameCounts.get(device.label) ?? 1)),
    [devices, selectedDevices, sharedNameCounts]
  );

  const logout = async () => {
    try {
      const left = await endAdminSession();
      if (!left) setError("ログアウトできませんでした。");
    } catch {
      setError("ログアウトできませんでした。");
    }
  };

  const togglePerson = (key: string) => {
    setTargetAll(false);
    setSelectedPersons((prev) =>
      prev.indexOf(key) >= 0 ? prev.filter((x) => x !== key) : prev.concat(key)
    );
  };

  const toggleDevice = (id: string) => {
    setTargetAll(false);
    setSelectedDevices((prev) =>
      prev.indexOf(id) >= 0 ? prev.filter((x) => x !== id) : prev.concat(id)
    );
  };

  const openPreview = () => {
    setError(null);
    if (!title.trim() || !body.trim()) {
      setError("タイトルと本文を入力してください。");
      return;
    }
    if (!targetAll && selectedPersons.length === 0 && selectedDevices.length === 0) {
      setError("配信対象を選んでください。");
      return;
    }
    setPreview(true);
  };

  const deliver = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      let expiresAt: string | null = null;
      if (expiresLocal.trim()) {
        const d = new Date(expiresLocal);
        if (Number.isNaN(d.getTime())) {
          setError("有効期限が不正です。");
          setBusy(false);
          return;
        }
        expiresAt = d.toISOString();
      }
      const res = await fetch("/api/admin/announcements", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          body,
          expiresAt,
          targetAll,
          personKeys: targetAll ? [] : selectedPersons,
          deviceIds: targetAll ? [] : selectedDevices,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "配信に失敗しました。");
        setBusy(false);
        return;
      }
      setTitle("");
      setBody("");
      setExpiresLocal("");
      setTargetAll(true);
      setSelectedPersons([]);
      setSelectedDevices([]);
      setPreview(false);
      setBusy(false);
      await load();
    } catch {
      setError("通信エラーです。");
      setBusy(false);
    }
  };

  const openDetail = async (id: string) => {
    setBusy(true);
    const res = await fetch(`/api/admin/announcements/${id}`, {
      credentials: "include",
      cache: "no-store",
    });
    setBusy(false);
    if (!res.ok) {
      setError("詳細を取得できませんでした。");
      return;
    }
    setDetail((await res.json()) as Detail);
  };

  const stop = async (id: string) => {
    if (!window.confirm("このお知らせの配信を停止しますか？")) return;
    setBusy(true);
    const res = await fetch(`/api/admin/announcements/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stop: true }),
    });
    setBusy(false);
    if (!res.ok) {
      setError("配信停止に失敗しました。");
      return;
    }
    setDetail(null);
    await load();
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
            <h1 className="text-xl font-bold text-[#1e3a5f] sm:text-2xl">お知らせ配信</h1>
            <p className="text-xs text-[#64748b]">管理者専用</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href="/admin/devices"
            className="inline-flex min-h-10 items-center rounded-lg border border-[#94a3b8] px-3 text-sm font-bold text-[#334155]"
          >
            端末管理
          </a>
          <a
            href="/admin/operation-logs"
            className="inline-flex min-h-10 items-center rounded-lg border border-[#1d4ed8] bg-[#eff6ff] px-3 text-sm font-bold text-[#1e3a8a]"
          >
            操作履歴
          </a>
          <a
            href="/admin/trash"
            className="inline-flex min-h-10 items-center rounded-lg border border-[#1d4ed8] bg-[#eff6ff] px-3 text-sm font-bold text-[#1e3a8a]"
          >
            ゴミ箱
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

      <section className="mb-6 rounded-xl border border-[#cbd5e1] bg-white p-4 shadow-sm">
        <h2 className="mb-3 text-lg font-bold text-[#1e3a5f]">新規配信</h2>
        <label className="mb-3 flex flex-col gap-1 text-sm font-bold text-[#334155]">
          タイトル
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="min-h-11 rounded-lg border border-[#cbd5e1] px-3 text-base font-normal"
            maxLength={200}
          />
        </label>
        <label className="mb-3 flex flex-col gap-1 text-sm font-bold text-[#334155]">
          本文
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
            className="rounded-lg border border-[#cbd5e1] px-3 py-2 text-base font-normal"
          />
        </label>
        <label className="mb-3 flex flex-col gap-1 text-sm font-bold text-[#334155]">
          有効期限（任意）
          <input
            type="datetime-local"
            value={expiresLocal}
            onChange={(e) => setExpiresLocal(e.target.value)}
            className="min-h-11 rounded-lg border border-[#cbd5e1] px-3 text-base font-normal"
          />
        </label>

        <fieldset className="mb-3">
          <legend className="mb-2 text-sm font-bold text-[#334155]">配信対象</legend>
          <label className="mb-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={targetAll}
              onChange={(e) => {
                setTargetAll(e.target.checked);
                if (e.target.checked) {
                  setSelectedPersons([]);
                  setSelectedDevices([]);
                }
              }}
            />
            全員（配信時点の有効な個人・共用端末を固定。後から登録した人には届きません）
          </label>
          {!targetAll && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-[#e2e8f0] p-2">
                <p className="mb-2 text-xs font-bold text-[#64748b]">個人</p>
                <div className="max-h-48 overflow-y-auto">
                  {persons.length === 0 ? (
                    <p className="text-sm text-[#64748b]">個人はいません。</p>
                  ) : (
                    persons.map((person) => (
                      <label key={person.personKey} className="mb-1 flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={selectedPersons.indexOf(person.personKey) >= 0}
                          onChange={() => togglePerson(person.personKey)}
                        />
                        <span>
                          {personChoiceLabel(person, personNameCounts.get(person.label) ?? 1)}
                        </span>
                      </label>
                    ))
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-[#e2e8f0] p-2">
                <p className="mb-2 text-xs font-bold text-[#64748b]">共用端末</p>
                <div className="max-h-48 overflow-y-auto">
                  {devices.length === 0 ? (
                    <p className="text-sm text-[#64748b]">共用端末はありません。</p>
                  ) : (
                    devices.map((device) => (
                      <label key={device.id} className="mb-1 flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={selectedDevices.indexOf(device.id) >= 0}
                          onChange={() => toggleDevice(device.id)}
                        />
                        <span>
                          {sharedChoiceLabel(device, sharedNameCounts.get(device.label) ?? 1)}
                        </span>
                      </label>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </fieldset>

        <button
          type="button"
          onClick={openPreview}
          className="min-h-11 rounded-lg bg-[#1e40af] px-4 text-sm font-bold text-white"
        >
          プレビュー・確認へ
        </button>
      </section>

      <section className="mb-6">
        <h2 className="mb-2 text-lg font-bold text-[#1e3a5f]">配信履歴</h2>
        <div className="flex flex-col gap-2">
          {list.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#cbd5e1] p-6 text-center text-[#64748b]">
              まだ配信がありません。
            </p>
          ) : (
            list.map((item) => (
              <article
                key={item.id}
                className="rounded-xl border border-[#cbd5e1] bg-white p-4 shadow-sm"
              >
                <div className="mb-1 flex flex-wrap items-start justify-between gap-2">
                  <h3 className="text-base font-bold text-[#0f172a]">{item.title}</h3>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-bold ${
                      item.status === "active"
                        ? "bg-[#dcfce7] text-[#166534]"
                        : "bg-[#fee2e2] text-[#b91c1c]"
                    }`}
                  >
                    {item.status === "active" ? "配信中" : "停止"}
                  </span>
                </div>
                <p className="text-sm text-[#64748b]">
                  配信: {formatDt(item.createdAt)}
                  {item.expiresAt ? ` ／ 期限: ${formatDt(item.expiresAt)}` : ""}
                </p>
                <p className="mt-1 text-sm font-bold text-[#334155]">
                  対象 {item.targetCount} ／ 確認済 {item.ackedCount} ／ 未確認{" "}
                  {item.unackedCount}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
                    onClick={() => void openDetail(item.id)}
                  >
                    確認状況
                  </button>
                  {item.status === "active" && (
                    <button
                      type="button"
                      disabled={busy}
                      className="min-h-10 rounded-lg border border-[#dc2626] bg-[#fef2f2] px-3 text-sm font-bold text-[#b91c1c]"
                      onClick={() => void stop(item.id)}
                    >
                      配信停止
                    </button>
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      {preview && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            zIndex: 60,
            background: "rgba(15,23,42,0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div className="w-full max-w-lg rounded-xl border border-[#cbd5e1] bg-white p-5 shadow-lg">
            <h3 className="mb-2 text-lg font-bold text-[#1e3a5f]">配信前プレビュー</h3>
            <p className="mb-1 text-xl font-bold">{title}</p>
            <pre className="mb-3 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[#f8fafc] p-3 text-sm">
              {body}
            </pre>
            <p className="mb-1 text-sm">
              有効期限: {expiresLocal ? formatDt(new Date(expiresLocal).toISOString()) : "なし"}
            </p>
            <p className="mb-3 text-sm">
              対象:{" "}
              {targetAll
                ? "全員"
                : [
                    selectedPersonLabels.length
                      ? `個人 ${selectedPersonLabels.join("、")}`
                      : "",
                    selectedDeviceLabels.length
                      ? `共用端末 ${selectedDeviceLabels.join("、")}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" ／ ")}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                className="min-h-11 rounded-lg bg-[#1e40af] px-4 text-sm font-bold text-white disabled:opacity-60"
                onClick={() => void deliver()}
              >
                {busy ? "配信中…" : "この内容で配信する"}
              </button>
              <button
                type="button"
                disabled={busy}
                className="min-h-11 rounded-lg border border-[#94a3b8] px-4 text-sm font-bold"
                onClick={() => setPreview(false)}
              >
                戻る
              </button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            zIndex: 60,
            background: "rgba(15,23,42,0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#cbd5e1] bg-white p-5 shadow-lg">
            <h3 className="mb-1 text-lg font-bold text-[#1e3a5f]">{detail.title}</h3>
            <p className="mb-2 text-sm text-[#64748b]">
              対象 {detail.targetCount} ／ 確認済 {detail.ackedCount} ／ 未確認{" "}
              {detail.unackedCount}
            </p>
            <table className="mb-4 w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#cbd5e1] text-left">
                  <th className="py-2 pr-2">宛先</th>
                  <th className="py-2 pr-2">区分</th>
                  <th className="py-2 pr-2">状態</th>
                  <th className="py-2">確認日時</th>
                </tr>
              </thead>
              <tbody>
                {detail.recipients.map((r) => (
                  <tr key={`${r.kind}:${r.key}`} className="border-b border-[#e2e8f0]">
                    <td className="py-2 pr-2 font-bold">
                      {r.label}
                      {r.acked && r.displayName ? (
                        <span className="block text-xs font-normal text-[#64748b]">
                          確認者表示: {r.displayName}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-2">
                      {r.kind === "person" ? "社員" : "端末"}
                    </td>
                    <td className="py-2 pr-2">
                      {r.acked ? "確認済み" : "未確認"}
                    </td>
                    <td className="py-2">{formatDt(r.ackedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button
              type="button"
              className="min-h-11 rounded-lg border border-[#94a3b8] px-4 text-sm font-bold"
              onClick={() => setDetail(null)}
            >
              閉じる
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
