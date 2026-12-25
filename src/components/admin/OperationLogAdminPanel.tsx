"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CompanyLogoMark } from "@/components/admin/AdminLogoTap";
import {
  endAdminSession,
  isBackForwardNavigation,
  watchAdminPageRestore,
} from "@/components/admin/admin-logout";
import {
  ACTION_LABELS,
  FEATURE_LABELS,
  actionLabel,
  featureLabel,
  fieldLabel,
  sourceLabel,
} from "@/lib/operation-log/labels";
import type { OperationLogDetailRow, OperationLogRow } from "@/lib/operation-log/types";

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

function renderFields(value: unknown): string {
  if (value == null) return "—";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "—";
  return entries
    .map(([key, item]) => `${fieldLabel(key)}: ${item == null || item === "" ? "—" : String(item)}`)
    .join("\n");
}

export function OperationLogAdminPanel() {
  const router = useRouter();
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [operatorName, setOperatorName] = useState("");
  const [feature, setFeature] = useState("");
  const [action, setAction] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<OperationLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [details, setDetails] = useState<OperationLogDetailRow[]>([]);
  const [detailPage, setDetailPage] = useState(1);
  const [detailTotal, setDetailTotal] = useState(0);
  const [detailPageSize, setDetailPageSize] = useState(50);
  const [pendingFailures, setPendingFailures] = useState(0);
  const [failures, setFailures] = useState<
    Array<{
      id: string;
      created_at: string;
      attempt_count: number;
      error_message: string;
    }>
  >([]);
  const [uncertainRequests, setUncertainRequests] = useState<
    Array<{
      id: string;
      actor_scope: string;
      idempotency_key: string;
      route: string;
      state: string;
      created_at: string;
      updated_at: string;
    }>
  >([]);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    const from = toIsoStart(fromDate);
    const to = toIsoEnd(toDate);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (deviceName.trim()) params.set("deviceName", deviceName.trim());
    if (operatorName.trim()) params.set("operatorName", operatorName.trim());
    if (feature) params.set("feature", feature);
    if (action) params.set("action", action);
    if (keyword.trim()) params.set("keyword", keyword.trim());
    params.set("page", String(page));
    params.set("pageSize", "50");
    return params.toString();
  }, [action, deviceName, feature, fromDate, keyword, operatorName, page, toDate]);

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
    const res = await fetch(`/api/admin/operation-logs?${queryString}`, {
      credentials: "include",
      cache: "no-store",
    });
    if (res.status === 403) {
      router.replace("/admin/login");
      return;
    }
    const body = (await res.json()) as {
      rows?: OperationLogRow[];
      total?: number;
      pageSize?: number;
      pendingFailures?: number;
      uncertainRequests?: number;
      error?: string;
    };
    setLoading(false);
    if (!res.ok) {
      setError(body.error ?? "操作履歴を取得できませんでした。");
      return;
    }
    setRows(body.rows ?? []);
    setTotal(body.total ?? 0);
    setPageSize(body.pageSize ?? 50);
    setPendingFailures(body.pendingFailures ?? 0);
    if ((body.pendingFailures ?? 0) > 0 || (body.uncertainRequests ?? 0) > 0) {
      const failRes = await fetch("/api/admin/operation-logs?failures=1", {
        credentials: "include",
        cache: "no-store",
      });
      if (failRes.ok) {
        const failBody = (await failRes.json()) as {
          failures?: Array<{
            id: string;
            created_at: string;
            attempt_count: number;
            error_message: string;
          }>;
          pending?: number;
          uncertain?: Array<{
            id: string;
            actor_scope: string;
            idempotency_key: string;
            route: string;
            state: string;
            created_at: string;
            updated_at: string;
          }>;
        };
        setFailures(failBody.failures ?? []);
        setPendingFailures(failBody.pending ?? failBody.failures?.length ?? 0);
        setUncertainRequests(failBody.uncertain ?? []);
      }
    } else {
      setFailures([]);
      setUncertainRequests([]);
    }
  }, [queryString, router]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => watchAdminPageRestore(() => router.replace("/admin/login")), [router]);

  const logout = async () => {
    await endAdminSession();
    router.replace("/admin/login");
  };

  const openDetail = async (id: string, page?: number) => {
    if (page == null && openId === id) {
      setOpenId(null);
      setDetails([]);
      setDetailTotal(0);
      setDetailPage(1);
      return;
    }
    const nextPage = page ?? 1;
    setOpenId(id);
    setDetailPage(nextPage);
    const res = await fetch(
      `/api/admin/operation-logs?id=${encodeURIComponent(id)}&page=${nextPage}&pageSize=50`,
      {
        credentials: "include",
        cache: "no-store",
      }
    );
    const body = (await res.json()) as {
      details?: OperationLogDetailRow[];
      total?: number;
      pageSize?: number;
    };
    setDetails(body.details ?? []);
    setDetailTotal(body.total ?? 0);
    setDetailPageSize(body.pageSize ?? 50);
  };

  const retryFailures = async () => {
    setError(null);
    const res = await fetch("/api/admin/operation-logs", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
    });
    const body = (await res.json()) as { error?: string; pending?: number };
    if (!res.ok) {
      setError(body.error ?? "操作履歴を再保存できませんでした。");
      return;
    }
    await load();
  };

  const exportExcel = async () => {
    setError(null);
    if (total > 10000) {
      setError(
        `操作履歴が${total}件あります。Excel出力は10,000件までです。期間を指定してから出力してください。`
      );
      return;
    }
    const params = new URLSearchParams(queryString);
    params.delete("page");
    params.delete("pageSize");
    const res = await fetch(`/api/admin/operation-logs/export?${params.toString()}`, {
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string };
      setError(body.error ?? "操作履歴を出力できませんでした。");
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "operation-logs.xls";
    link.click();
    URL.revokeObjectURL(url);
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
            <h1 className="text-xl font-bold text-[#1e3a5f] sm:text-2xl">操作履歴</h1>
            <p className="text-xs text-[#64748b]">管理者専用・閲覧と出力のみ</p>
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
            href="/admin/announcements"
            className="inline-flex min-h-10 items-center rounded-lg border border-[#1d4ed8] bg-[#eff6ff] px-3 text-sm font-bold text-[#1e3a8a]"
          >
            お知らせ配信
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

      {error ? (
        <p className="mb-3 rounded-lg bg-[#fef2f2] px-3 py-2 text-sm font-bold text-[#b91c1c]">{error}</p>
      ) : null}

      {pendingFailures > 0 ? (
        <section className="mb-3 rounded-lg border border-[#f59e0b] bg-[#fffbeb] p-3">
          <p className="text-sm font-bold text-[#92400e]">
            操作履歴の保存に失敗した操作が{pendingFailures}件あります。業務データは更新済みです。
          </p>
          <ul className="mt-2 text-sm text-[#92400e]">
            {failures.map((item) => (
              <li key={item.id}>
                {formatJst(item.created_at)} ／ 再試行{item.attempt_count}回 ／ {item.error_message}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => void retryFailures()}
            className="mt-2 min-h-10 rounded-lg border border-[#92400e] px-3 text-sm font-bold text-[#92400e]"
          >
            履歴を再保存
          </button>
        </section>
      ) : null}

      {uncertainRequests.length > 0 ? (
        <section className="mb-3 rounded-lg border border-[#b45309] bg-[#fff7ed] p-3">
          <p className="text-sm font-bold text-[#9a3412]">
            成否を確認できない操作が{uncertainRequests.length}件あります。同じ操作は再実行していません。
          </p>
          <ul className="mt-2 text-sm text-[#9a3412]">
            {uncertainRequests.map((item) => (
              <li key={item.id}>
                {formatJst(item.updated_at || item.created_at)} ／ {item.state === "uncertain" ? "成否不明" : "処理中"} ／ {item.route} ／ {item.actor_scope}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mb-4 rounded-lg border border-[#cbd5e1] bg-white p-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm">
            開始日
            <input
              type="date"
              value={fromDate}
              onChange={(event) => {
                setPage(1);
                setFromDate(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded border border-[#94a3b8] px-2"
            />
          </label>
          <label className="text-sm">
            終了日
            <input
              type="date"
              value={toDate}
              onChange={(event) => {
                setPage(1);
                setToDate(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded border border-[#94a3b8] px-2"
            />
          </label>
          <label className="text-sm">
            端末名
            <input
              value={deviceName}
              onChange={(event) => {
                setPage(1);
                setDeviceName(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded border border-[#94a3b8] px-2"
            />
          </label>
          <label className="text-sm">
            操作者名
            <input
              value={operatorName}
              onChange={(event) => {
                setPage(1);
                setOperatorName(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded border border-[#94a3b8] px-2"
            />
          </label>
          <label className="text-sm">
            対象機能
            <select
              value={feature}
              onChange={(event) => {
                setPage(1);
                setFeature(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded border border-[#94a3b8] px-2"
            >
              <option value="">すべて</option>
              {Object.entries(FEATURE_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            操作種別
            <select
              value={action}
              onChange={(event) => {
                setPage(1);
                setAction(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded border border-[#94a3b8] px-2"
            >
              <option value="">すべて</option>
              {Object.entries(ACTION_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm sm:col-span-2">
            キーワード
            <input
              value={keyword}
              onChange={(event) => {
                setPage(1);
                setKeyword(event.target.value);
              }}
              className="mt-1 min-h-10 w-full rounded border border-[#94a3b8] px-2"
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="min-h-10 rounded-lg border border-[#1e3a5f] bg-[#1e3a5f] px-3 text-sm font-bold text-white"
          >
            再表示
          </button>
          <button
            type="button"
            onClick={() => void exportExcel()}
            className="min-h-10 rounded-lg border border-[#94a3b8] px-3 text-sm font-bold"
          >
            Excel出力
          </button>
        </div>
        <p className="mt-2 text-xs text-[#64748b]">
          Excel出力は10,000件までです。件数が多いときは期間を指定してください。
        </p>
      </section>

      <p className="mb-2 text-sm text-[#475569]">
        {loading ? "読み込み中…" : `${total}件中 ${rows.length}件を表示`}
      </p>

      <div className="overflow-x-auto rounded-lg border border-[#cbd5e1] bg-white">
        <table className="min-w-[960px] w-full text-left text-sm">
          <thead className="bg-[#e2e8f0]">
            <tr>
              <th className="px-2 py-2">操作日時</th>
              <th className="px-2 py-2">端末名</th>
              <th className="px-2 py-2">操作者</th>
              <th className="px-2 py-2">操作元</th>
              <th className="px-2 py-2">機能</th>
              <th className="px-2 py-2">種別</th>
              <th className="px-2 py-2">対象</th>
              <th className="px-2 py-2">詳細</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-[#e2e8f0] align-top">
                <td className="px-2 py-2 whitespace-nowrap">{formatJst(row.occurred_at)}</td>
                <td className="px-2 py-2">
                  {row.device_name || "—"}
                  {row.extension_number ? ` ／ 内線${row.extension_number}` : ""}
                </td>
                <td className="px-2 py-2">
                  {row.operator_identified
                    ? row.operator_name
                    : row.ownership_type === "shared"
                      ? "共用端末（操作者は断定しない）"
                      : "—"}
                </td>
                <td className="px-2 py-2">{sourceLabel(row.source)}</td>
                <td className="px-2 py-2">{featureLabel(row.feature)}</td>
                <td className="px-2 py-2">{actionLabel(row.action)}</td>
                <td className="px-2 py-2">
                  {row.target_name || "—"}
                  {row.summary ? <div className="text-xs text-[#64748b]">{row.summary}</div> : null}
                </td>
                <td className="px-2 py-2">
                  <button
                    type="button"
                    className="min-h-10 rounded border border-[#94a3b8] px-2 text-sm font-bold"
                    onClick={() => void openDetail(row.id)}
                  >
                    {openId === row.id ? "閉じる" : "変更内容"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {openId
        ? rows
            .filter((row) => row.id === openId)
            .map((row) => (
              <section key={`${row.id}-detail`} className="mt-3 rounded-lg border border-[#cbd5e1] bg-white p-3">
                <p className="mb-2 font-bold">変更前・変更後</p>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <pre className="whitespace-pre-wrap rounded bg-[#f8fafc] p-2 text-sm">
                    {renderFields(row.before_data)}
                  </pre>
                  <pre className="whitespace-pre-wrap rounded bg-[#f8fafc] p-2 text-sm">
                    {renderFields(row.after_data)}
                  </pre>
                </div>
                {detailTotal > 0 ? (
                  <div className="mt-3">
                    <p className="mb-2 font-bold">
                      取込・同期の明細（{detailTotal}件中 {details.length}件を表示）
                    </p>
                    {details.map((detail) => (
                      <div key={detail.id} className="mb-2 rounded border border-[#e2e8f0] p-2 text-sm">
                        <p className="font-bold">
                          {detail.line_no}. {detail.target_name || detail.target_id || "対象"}
                        </p>
                        <pre className="whitespace-pre-wrap">{renderFields(detail.before_data)}</pre>
                        <pre className="whitespace-pre-wrap">{renderFields(detail.after_data)}</pre>
                      </div>
                    ))}
                    {detailTotal > detailPageSize ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={detailPage <= 1}
                          onClick={() => void openDetail(row.id, Math.max(1, detailPage - 1))}
                          className="min-h-10 rounded border border-[#94a3b8] px-3 text-sm font-bold"
                        >
                          明細の前へ
                        </button>
                        <span className="text-sm">
                          {detailPage} / {Math.max(1, Math.ceil(detailTotal / detailPageSize))}
                        </span>
                        <button
                          type="button"
                          disabled={detailPage >= Math.ceil(detailTotal / detailPageSize)}
                          onClick={() => void openDetail(row.id, detailPage + 1)}
                          className="min-h-10 rounded border border-[#94a3b8] px-3 text-sm font-bold"
                        >
                          明細の次へ
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ))
        : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => setPage((current) => Math.max(1, current - 1))}
          className="min-h-10 rounded border border-[#94a3b8] px-3 text-sm font-bold"
        >
          前へ
        </button>
        <span className="text-sm">
          {page} / {pageCount}
        </span>
        <button
          type="button"
          disabled={page >= pageCount}
          onClick={() => setPage((current) => current + 1)}
          className="min-h-10 rounded border border-[#94a3b8] px-3 text-sm font-bold"
        >
          次へ
        </button>
      </div>
    </main>
  );
}
