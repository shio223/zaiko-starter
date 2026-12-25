"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CompanyLogoMark } from "@/components/admin/AdminLogoTap";
import {
  endAdminSession,
  isBackForwardNavigation,
  watchAdminPageRestore,
} from "@/components/admin/admin-logout";
import { TRASH_KIND_LABELS, type CalendarTrashRow } from "@/lib/schedule/calendar-trash-shared";

function formatJst(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function toIsoStart(date: string): string | null {
  if (!date) return null;
  return `${date}T00:00:00+09:00`;
}

function toIsoEnd(date: string): string | null {
  if (!date) return null;
  return `${date}T23:59:59.999+09:00`;
}

function equipmentText(row: CalendarTrashRow): string {
  const items = Array.isArray(row.equipment_summary) ? row.equipment_summary : [];
  if (items.length === 0) return "—";
  return items
    .map((item) =>
      [item.equipment_name, item.machine_number, item.facility_name].filter(Boolean).join(" / ")
    )
    .filter(Boolean)
    .join("、") || "—";
}

export function TrashAdminPanel() {
  const router = useRouter();
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [kind, setKind] = useState("");
  const [operatorName, setOperatorName] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<CalendarTrashRow[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<{
    row: CalendarTrashRow;
    impact: string[];
    conflict: string | null;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    const from = toIsoStart(fromDate);
    const to = toIsoEnd(toDate);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (kind) params.set("kind", kind);
    if (operatorName.trim()) params.set("operatorName", operatorName.trim());
    if (keyword.trim()) params.set("keyword", keyword.trim());
    params.set("page", String(page));
    params.set("pageSize", "50");
    return params.toString();
  }, [fromDate, keyword, kind, operatorName, page, toDate]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const session = await fetch("/api/admin/session", {
      credentials: "include",
      cache: "no-store",
    });
    if (!session.ok) {
      router.replace("/admin/login");
      return;
    }
    const res = await fetch(`/api/admin/trash?${queryString}`, {
      credentials: "include",
      cache: "no-store",
    });
    if (res.status === 403) {
      router.replace("/admin/login");
      return;
    }
    const body = (await res.json()) as {
      rows?: CalendarTrashRow[];
      total?: number;
      pageSize?: number;
      error?: string;
    };
    setLoading(false);
    if (!res.ok) {
      setError(body.error ?? "ゴミ箱を取得できませんでした。");
      return;
    }
    setRows(body.rows ?? []);
    setTotal(body.total ?? 0);
    setPageSize(body.pageSize ?? 50);
  }, [queryString, router]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => watchAdminPageRestore(() => router.replace("/admin/login")), [router]);

  const logout = async () => {
    await endAdminSession();
    router.replace("/admin/login");
  };

  const openPreview = async (id: string) => {
    setError(null);
    const res = await fetch(`/api/admin/trash/${id}`, {
      credentials: "include",
      cache: "no-store",
    });
    const body = (await res.json()) as {
      row?: CalendarTrashRow;
      impact?: string[];
      conflict?: string | null;
      error?: string;
    };
    if (!res.ok || !body.row) {
      setError(body.error ?? "復元内容を確認できませんでした。");
      return;
    }
    setPreview({
      row: body.row,
      impact: body.impact ?? [],
      conflict: body.conflict ?? null,
    });
  };

  const restore = async () => {
    if (!preview || preview.conflict) return;
    setRestoring(true);
    setError(null);
    const res = await fetch(`/api/admin/trash/${preview.row.id}/restore`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "Idempotency-Key": crypto.randomUUID() },
    });
    const body = (await res.json()) as { error?: string };
    setRestoring(false);
    if (!res.ok) {
      setError(body.error ?? "復元できませんでした。");
      return;
    }
    setPreview(null);
    await load();
  };

  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  if (typeof window !== "undefined" && isBackForwardNavigation()) {
    // 復元時は watchAdminPageRestore がログインへ戻す
  }

  return (
    <main
      className="mx-auto min-h-screen-safe max-w-6xl px-3 py-4 sm:px-6"
      style={{ fontFamily: "sans-serif", minHeight: "100vh", background: "#f8fafc" }}
    >
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#cbd5e1] pb-3">
        <div className="flex items-center gap-3">
          <CompanyLogoMark compact />
          <div>
            <h1 className="text-xl font-bold text-[#1e3a5f] sm:text-2xl">ゴミ箱</h1>
            <p className="text-xs text-[#64748b]">管理者専用・復元のみ。完全削除はしません。</p>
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

      {error ? (
        <p className="mb-3 rounded-lg bg-[#fef2f2] px-3 py-2 text-sm font-bold text-[#b91c1c]">{error}</p>
      ) : null}

      <section className="mb-4 rounded-lg border border-[#cbd5e1] bg-white p-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <label className="text-sm font-bold text-[#334155]">
            開始日
            <input
              type="date"
              value={fromDate}
              onChange={(event) => {
                setPage(1);
                setFromDate(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded-lg border border-[#94a3b8] px-2"
            />
          </label>
          <label className="text-sm font-bold text-[#334155]">
            終了日
            <input
              type="date"
              value={toDate}
              onChange={(event) => {
                setPage(1);
                setToDate(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded-lg border border-[#94a3b8] px-2"
            />
          </label>
          <label className="text-sm font-bold text-[#334155]">
            種類
            <select
              value={kind}
              onChange={(event) => {
                setPage(1);
                setKind(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded-lg border border-[#94a3b8] px-2"
            >
              <option value="">すべて</option>
              {Object.entries(TRASH_KIND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-bold text-[#334155]">
            氏名
            <input
              value={operatorName}
              onChange={(event) => {
                setPage(1);
                setOperatorName(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded-lg border border-[#94a3b8] px-2"
            />
          </label>
          <label className="text-sm font-bold text-[#334155]">
            キーワード
            <input
              value={keyword}
              onChange={(event) => {
                setPage(1);
                setKeyword(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded-lg border border-[#94a3b8] px-2"
            />
          </label>
        </div>
      </section>

      <p className="mb-2 text-sm text-[#475569]">
        {loading ? "読み込み中です。" : `${total}件`}
      </p>

      <div className="space-y-3">
        {rows.map((row) => (
          <article key={row.id} className="rounded-lg border border-[#cbd5e1] bg-white p-3">
            <p className="text-sm font-bold text-[#1e3a5f]">
              {formatJst(row.deleted_at)} ／ {TRASH_KIND_LABELS[row.target_kind] ?? row.target_kind}
            </p>
            <p className="mt-1 text-sm text-[#334155]">
              {row.device_name || "（端末名なし）"} ／ {row.operator_name || "（氏名なし）"} ／ 内線{" "}
              {row.extension_number || "—"}
            </p>
            <p className="mt-1 text-sm text-[#334155]">
              {row.customer_name || "（お客様名なし）"} ／ {row.work_date || "（作業日なし）"}
            </p>
            <p className="mt-1 text-sm text-[#334155]">{equipmentText(row)}</p>
            <details className="mt-2">
              <summary className="cursor-pointer text-sm font-bold text-[#1d4ed8]">削除内容の詳細</summary>
              <pre className="mt-2 overflow-auto whitespace-pre-wrap text-xs text-[#334155]">
                {JSON.stringify(row.snapshot, null, 2)}
              </pre>
            </details>
            <button
              type="button"
              onClick={() => void openPreview(row.id)}
              className="mt-3 min-h-10 rounded-lg bg-[#1d4ed8] px-3 text-sm font-bold text-white"
            >
              復元
            </button>
          </article>
        ))}
      </div>

      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => setPage((current) => Math.max(1, current - 1))}
          className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
        >
          前へ
        </button>
        <span className="text-sm text-[#475569]">
          {page} / {pageCount}
        </span>
        <button
          type="button"
          disabled={page >= pageCount}
          onClick={() => setPage((current) => current + 1)}
          className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
        >
          次へ
        </button>
      </div>

      {preview ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3">
          <div className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-lg bg-white p-4">
            <h2 className="text-lg font-bold text-[#1e3a5f]">復元の確認</h2>
            <p className="mt-2 text-sm text-[#334155]">
              {TRASH_KIND_LABELS[preview.row.target_kind] ?? preview.row.target_kind} ／{" "}
              {preview.row.customer_name || "（お客様名なし）"} ／ {preview.row.work_date || "（作業日なし）"}
            </p>
            <ul className="mt-2 list-disc pl-5 text-sm text-[#334155]">
              {preview.impact.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            {preview.conflict ? (
              <p className="mt-3 rounded-lg bg-[#fef2f2] px-3 py-2 text-sm font-bold text-[#b91c1c]">
                {preview.conflict}
              </p>
            ) : (
              <p className="mt-3 text-sm text-[#334155]">この内容で復元します。よろしいですか。</p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={Boolean(preview.conflict) || restoring}
                onClick={() => void restore()}
                className="min-h-10 rounded-lg bg-[#1d4ed8] px-3 text-sm font-bold text-white disabled:opacity-50"
              >
                復元する
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
