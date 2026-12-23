"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { authedFetch } from "@/lib/api/authed-fetch";
import { useAuthLock } from "@/components/auth/AuthLockProvider";
import {
  SERVICE_RECORD_CATEGORIES,
  SERVICE_RECORD_COLUMNS,
  SERVICE_RECORD_EDITABLE,
  SERVICE_RECORD_REPORTS,
  SERVICE_RECORD_SPASS,
  SERVICE_RECORDS_MISSING_MESSAGE,
  type ServiceRecordColumnKey,
  type ServiceRecordEditableKey,
} from "@/lib/service-records/constants";
import { displayWorkDate } from "@/lib/service-records/display";
import { groupServiceRecords, rowMatchesFilters, rowMatchesSearch } from "@/lib/service-records/group";
import { serviceRecordsToCsv, serviceRecordsToExcelXml } from "@/lib/service-records/export";
import type { ServiceRecord } from "@/lib/service-records/types";

function currentMonth(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "2026";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

function shiftMonth(yearMonth: string, delta: number): string {
  const [year, month] = yearMonth.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function download(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function optionsFor(key: ServiceRecordEditableKey): readonly string[] | null {
  if (key === "category") return SERVICE_RECORD_CATEGORIES;
  if (key === "report_status") return SERVICE_RECORD_REPORTS;
  if (key === "spass_status") return SERVICE_RECORD_SPASS;
  return null;
}

export function ServiceRecordsBoard() {
  const { scheduleDisplay } = useAuthLock();
  const [month, setMonth] = useState(currentMonth);
  const [rows, setRows] = useState<ServiceRecord[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ id: string; key: ServiceRecordEditableKey; value: string } | null>(
    null
  );
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (silent: boolean) => {
    if (!silent) setError(null);
    const res = await authedFetch(`/api/bff/service-records?month=${encodeURIComponent(month)}`);
    const body = (await res.json()) as {
      data?: ServiceRecord[];
      canEdit?: boolean;
      error?: string;
      missing?: boolean;
    };
    if (!res.ok) {
      setMissing(Boolean(body.missing) || res.status === 503);
      setError(body.error || SERVICE_RECORDS_MISSING_MESSAGE);
      setCanEdit(!scheduleDisplay);
      if (!silent) setRows([]);
      return;
    }
    setMissing(false);
    setCanEdit(Boolean(body.canEdit) && !scheduleDisplay);
    const next = body.data ?? [];
    const draft = editingRef.current;
    setRows((current) => {
      if (!draft) return next;
      return next.map((row) => {
        if (row.id !== draft.id) return row;
        const previous = current.find((item) => item.id === draft.id);
        return previous ? { ...row, [draft.key]: previous[draft.key] } : row;
      });
    });
  }, [month, scheduleDisplay]);

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      void load(true);
    }, 20000);
    return () => window.clearInterval(timer);
  }, [load]);

  const visible = useMemo(
    () => rows.filter((row) => rowMatchesSearch(row, search) && rowMatchesFilters(row, filters)),
    [rows, filters, search]
  );
  const groups = useMemo(() => groupServiceRecords(visible), [visible]);

  const startEdit = (row: ServiceRecord, key: ServiceRecordColumnKey) => {
    if (!canEdit) return;
    if (!(SERVICE_RECORD_EDITABLE as readonly string[]).includes(key)) return;
    if (row.record_status === "deleted") return;
    setEditing({ id: row.id, key: key as ServiceRecordEditableKey, value: String(row[key] ?? "") });
  };

  const cancelEdit = () => setEditing(null);

  const confirmEdit = async () => {
    if (!editing) return;
    const row = rows.find((item) => item.id === editing.id);
    if (!row) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/bff/service-records/${encodeURIComponent(row.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ updated_at: row.updated_at, [editing.key]: editing.value }),
      });
      const body = (await res.json()) as { data?: ServiceRecord; error?: string };
      if (!res.ok || !body.data) {
        setError(body.error || "保存できませんでした。");
        return;
      }
      setRows((current) => current.map((item) => (item.id === body.data?.id ? body.data : item)));
      setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  const addManual = async () => {
    if (!canEdit) return;
    const workDate = `${month}-01`;
    setBusy(true);
    try {
      const res = await authedFetch("/api/bff/service-records/manual", {
        method: "POST",
        body: JSON.stringify({ work_date: workDate }),
      });
      const body = (await res.json()) as { data?: ServiceRecord; error?: string };
      if (!res.ok || !body.data) {
        setError(body.error || "追加できませんでした。");
        return;
      }
      setRows((current) => [...current, body.data as ServiceRecord]);
    } finally {
      setBusy(false);
    }
  };

  const retrySync = async () => {
    if (!canEdit) return;
    setBusy(true);
    try {
      const res = await authedFetch("/api/bff/service-records/sync", { method: "POST" });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) setError(body.error || "同期できませんでした。");
      await load(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="service-records-page">
      <header className="service-records-header">
        <div>
          <Link href="/" className="service-records-back">
            トップへ戻る
          </Link>
          <h1>サービス実績</h1>
        </div>
        <div className="service-records-toolbar">
          <button type="button" onClick={() => setMonth((value) => shiftMonth(value, -1))}>
            前月
          </button>
          <button type="button" onClick={() => setMonth(currentMonth())}>
            今月
          </button>
          <button type="button" onClick={() => setMonth((value) => shiftMonth(value, 1))}>
            翌月
          </button>
          <input
            type="month"
            value={month}
            onChange={(event) => setMonth(event.target.value)}
            aria-label="年月"
          />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="検索"
            aria-label="サービス実績を検索"
          />
          <button
            type="button"
            onClick={() => download(`service-records-${month}.csv`, serviceRecordsToCsv(visible), "text/csv")}
          >
            CSV出力
          </button>
          <button
            type="button"
            onClick={() =>
              download(
                `service-records-${month}.xls`,
                serviceRecordsToExcelXml(visible),
                "application/vnd.ms-excel"
              )
            }
          >
            Excel出力
          </button>
          {canEdit ? (
            <>
              {!missing && (
                <>
                  <button type="button" onClick={() => void addManual()} disabled={busy}>
                    手動追加
                  </button>
                  <button type="button" onClick={() => void retrySync()} disabled={busy}>
                    同期の再実行
                  </button>
                </>
              )}
            </>
          ) : (
            <span className="service-records-readonly">閲覧・出力のみ</span>
          )}
        </div>
      </header>

      {error ? <p className="service-records-error">{error}</p> : null}
      {missing ? <p className="service-records-error">{SERVICE_RECORDS_MISSING_MESSAGE}</p> : null}

      <div className="service-records-scroll">
        <table className="service-records-table">
          <thead>
            <tr>
              {SERVICE_RECORD_COLUMNS.map((col) => (
                <th key={col.key}>{col.label}</th>
              ))}
            </tr>
            <tr>
              {SERVICE_RECORD_COLUMNS.map((col) => (
                <th key={`${col.key}-filter`}>
                  <input
                    value={filters[col.key] ?? ""}
                    onChange={(event) =>
                      setFilters((current) => ({ ...current, [col.key]: event.target.value }))
                    }
                    aria-label={`${col.label}で絞り込み`}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) =>
              group.rows.map((row, index) => {
                const merge = group.rows.length > 1;
                const pink = row.spass_status === "確定";
                return (
                  <tr
                    key={row.id}
                    className={`${pink ? "is-spass" : ""}${row.record_status === "deleted" ? " is-deleted" : ""}${
                      index === 0 ? " is-group-start" : ""
                    }`}
                  >
                    {index === 0 ? (
                      <td rowSpan={merge ? group.rows.length : 1} className="is-merged">
                        {displayWorkDate(row)}
                      </td>
                    ) : null}
                    {index === 0 ? (
                      <td rowSpan={merge ? group.rows.length : 1} className="is-merged is-company">
                        {row.company_name}
                      </td>
                    ) : null}
                    {SERVICE_RECORD_COLUMNS.slice(2).map((col) => {
                      const editable = (SERVICE_RECORD_EDITABLE as readonly string[]).includes(col.key);
                      const active = editing?.id === row.id && editing.key === col.key;
                      const options = editable ? optionsFor(col.key as ServiceRecordEditableKey) : null;
                      return (
                        <td
                          key={col.key}
                          className={editable && canEdit ? "is-editable" : undefined}
                          onClick={() => {
                            if (!active) startEdit(row, col.key);
                          }}
                        >
                          {active ? (
                            <div className="service-records-edit" onClick={(event) => event.stopPropagation()}>
                              {options ? (
                                <select
                                  value={editing.value}
                                  onChange={(event) =>
                                    setEditing({ ...editing, value: event.target.value })
                                  }
                                >
                                  <option value="">（未選択）</option>
                                  {options.map((option) => (
                                    <option key={option} value={option}>
                                      {option}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  value={editing.value}
                                  onChange={(event) =>
                                    setEditing({ ...editing, value: event.target.value })
                                  }
                                  autoFocus
                                />
                              )}
                              <button type="button" onClick={() => void confirmEdit()} disabled={busy}>
                                確定
                              </button>
                              <button type="button" onClick={cancelEdit}>
                                キャンセル
                              </button>
                            </div>
                          ) : (
                            String(row[col.key] ?? "")
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}
