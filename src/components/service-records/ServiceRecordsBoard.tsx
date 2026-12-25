"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { authedFetch } from "@/lib/api/authed-fetch";
import { useAuthLock } from "@/components/auth/AuthLockProvider";
import {
  SERVICE_RECORD_CATEGORIES,
  SERVICE_RECORD_COLUMNS,
  SERVICE_RECORD_EDITABLE,
  SERVICE_RECORD_INPUT_HEADERS,
  SERVICE_RECORD_MANUAL_EDITABLE,
  SERVICE_RECORD_REPORTS,
  SERVICE_RECORD_SPASS,
  SERVICE_RECORDS_MISSING_MESSAGE,
  isServiceRecordTrialOrClaim,
  type ServiceRecordColumnKey,
  type ServiceRecordEditableKey,
} from "@/lib/service-records/constants";
import { displayWorkDate, isFutureServiceRecordDate } from "@/lib/service-records/display";
import { groupServiceRecords, rowMatchesFilters, rowMatchesSearch } from "@/lib/service-records/group";
import { serviceRecordsToCsv, serviceRecordsToExcelXml } from "@/lib/service-records/export";
import type { ServiceRecord } from "@/lib/service-records/types";
import { MonthPickerDialog } from "@/components/schedule/MonthPickerDialog";
import { addDays, formatMonthKey, todayDateKey } from "@/lib/utils/schedule-date";

type ManualDraft = Record<(typeof SERVICE_RECORD_COLUMNS)[number]["key"], string>;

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

function emptyManualDraft(month: string): ManualDraft {
  const today = todayDateKey();
  return {
    work_date: today.startsWith(month) ? today : `${month}-01`,
    company_name: "",
    equipment_name: "",
    machine_number: "",
    facility_name: "",
    category: "",
    work_content: "",
    work_hours: "",
    customer_contact: "",
    workers: "",
    report_status: "",
    spass_status: "",
    slip_number: "",
    notes: "",
  };
}

function canEditKey(row: ServiceRecord, key: ServiceRecordColumnKey): boolean {
  if (row.record_status === "deleted") return false;
  if (row.source_kind === "manual") {
    return (SERVICE_RECORD_MANUAL_EDITABLE as readonly string[]).includes(key);
  }
  return (SERVICE_RECORD_EDITABLE as readonly string[]).includes(key);
}

function columnLabel(key: ServiceRecordEditableKey): string {
  return SERVICE_RECORD_COLUMNS.find((col) => col.key === key)?.label ?? key;
}

function machineInfo(row: ServiceRecord): string {
  const name = (row.equipment_name ?? "").trim();
  const number = (row.machine_number ?? "").trim();
  if (name && number) return `${name} ${number}`;
  return name || number || "機械なし";
}

function isLongTextKey(key: ServiceRecordEditableKey): boolean {
  return key === "notes" || key === "work_content";
}

/** 日本時間の午前0時を越えたら「今日」を更新する */
function useTokyoToday(): string {
  const [today, setToday] = useState(todayDateKey);
  useEffect(() => {
    let timer = 0;
    const arm = () => {
      const nextKey = addDays(todayDateKey(), 1);
      const nextMidnight = new Date(`${nextKey}T00:00:00+09:00`).getTime();
      const wait = Math.max(1000, nextMidnight - Date.now() + 500);
      timer = window.setTimeout(() => {
        setToday(todayDateKey());
        arm();
      }, wait);
    };
    arm();
    const onVisible = () => {
      if (document.visibilityState === "visible") setToday(todayDateKey());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return today;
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
  const [editing, setEditing] = useState<{
    id: string;
    key: ServiceRecordEditableKey;
    value: string;
    slipMark?: string;
  } | null>(
    null
  );
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const editInputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null>(null);
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);
  const [manualDraft, setManualDraft] = useState<ManualDraft | null>(null);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ServiceRecord | null>(null);
  const [deletePreview, setDeletePreview] = useState<{
    canDeleteCalendar: boolean;
    calendarBlockReason: string;
    workDate: string;
    companyName: string;
    equipmentName: string;
    machineNumber: string;
    calendarDate: string;
    calendarCustomer: string;
    calendarMachines: string[];
    otherMachineCount: number;
    otherSeriesDayCount: number;
    recordCount: number;
    calendarCount: number;
  } | null>(null);
  const [deleteStep, setDeleteStep] = useState<"choose" | "record" | "calendar">("record");
  const today = useTokyoToday();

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
    if (!canEditKey(row, key)) return;
    setEditing({
      id: row.id,
      key: key as ServiceRecordEditableKey,
      value: String(row[key] ?? ""),
      slipMark: key === "slip_number" ? String(row.slip_mark ?? "") : undefined,
    });
  };

  const cancelEdit = () => {
    if (busy) return;
    setEditing(null);
  };

  const confirmEdit = async () => {
    if (!editing) return;
    const row = rows.find((item) => item.id === editing.id);
    if (!row) return;
    if (savingRef.current) return;
    const scrollTop = scrollRef.current?.scrollTop ?? 0;
    const scrollLeft = scrollRef.current?.scrollLeft ?? 0;
    savingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const originalSlip = String(row.slip_number ?? "").trim();
      const slipNumber = editing.key === "slip_number" ? editing.value.trim() : "";
      const payload: Record<string, string> = {
        updated_at: row.updated_at,
        [editing.key]: editing.value,
      };
      if (editing.key === "slip_number") {
        const enteredNewNumber = slipNumber !== "" && slipNumber !== originalSlip;
        payload.slip_mark = enteredNewNumber ? "" : String(editing.slipMark ?? "");
      }
      const res = await authedFetch(`/api/bff/service-records/${encodeURIComponent(row.id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as { data?: ServiceRecord; error?: string };
      if (!res.ok || !body.data) {
        setError(body.error || "保存できませんでした。");
        return;
      }
      setRows((current) => current.map((item) => (item.id === body.data?.id ? body.data : item)));
      setEditing(null);
      window.requestAnimationFrame(() => {
        if (!scrollRef.current) return;
        scrollRef.current.scrollTop = scrollTop;
        scrollRef.current.scrollLeft = scrollLeft;
      });
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  const editingId = editing?.id ?? null;
  const editingKey = editing?.key ?? null;
  useEffect(() => {
    if (!editingId || !editingKey) return;
    const timer = window.setTimeout(() => {
      editInputRef.current?.focus();
    }, 0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setEditing(null);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [editingId, editingKey, busy]);

  const openManual = () => {
    if (!canEdit || busy) return;
    setError(null);
    setManualDraft(emptyManualDraft(month));
  };

  const cancelManual = () => {
    if (busy) return;
    setManualDraft(null);
  };

  const saveManual = async () => {
    if (!canEdit || !manualDraft) return;
    if (savingRef.current) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(manualDraft.work_date)) {
      setError("作業日を確認してください。");
      return;
    }
    const filled = SERVICE_RECORD_COLUMNS.some(
      (col) => col.key !== "work_date" && manualDraft[col.key].trim() !== ""
    );
    if (!filled) {
      setError("作業日以外の項目を入力してください。講習・研修などでお客様名が空欄でも登録できます。");
      return;
    }
    savingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await authedFetch("/api/bff/service-records/manual", {
        method: "POST",
        body: JSON.stringify(manualDraft),
      });
      const body = (await res.json()) as { data?: ServiceRecord; error?: string };
      if (!res.ok || !body.data) {
        setError(body.error || "追加できませんでした。");
        return;
      }
      setManualDraft(null);
      if ((body.data.work_date ?? "").startsWith(month) || !body.data.work_date) {
        setRows((current) => [...current, body.data as ServiceRecord]);
      } else {
        await load(true);
      }
    } finally {
      savingRef.current = false;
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

  const closeDelete = () => {
    setDeleteTarget(null);
    setDeletePreview(null);
    setDeleteStep("record");
  };

  const askDelete = async () => {
    if (!canEdit || busy || !selectedId) return;
    const row = rows.find((item) => item.id === selectedId);
    if (!row) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/bff/service-records/${encodeURIComponent(row.id)}`);
      const body = (await res.json()) as {
        data?: NonNullable<typeof deletePreview>;
        error?: string;
      };
      if (!res.ok || !body.data) {
        setError(body.error || "削除内容を確認できませんでした。");
        return;
      }
      setDeleteTarget(row);
      setDeletePreview(body.data);
      setDeleteStep(body.data.canDeleteCalendar ? "choose" : "record");
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async (mode: "record" | "record_and_calendar") => {
    if (!canEdit || !deleteTarget) return;
    if (savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/bff/service-records/${encodeURIComponent(deleteTarget.id)}`, {
        method: "DELETE",
        body: JSON.stringify({ mode }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(body.error || "削除できませんでした。");
        return;
      }
      setRows((current) => current.filter((item) => item.id !== deleteTarget.id));
      setSelectedId(null);
      closeDelete();
      setEditing(null);
    } finally {
      savingRef.current = false;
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
          <Link href={`/schedule/month?ym=${encodeURIComponent(month)}`} className="service-records-back">
            月間予定へ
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
          <button
            type="button"
            className="service-records-month-btn"
            onClick={() => setMonthPickerOpen(true)}
            aria-haspopup="dialog"
            aria-label={`${formatMonthKey(month)}。月を選択`}
          >
            {formatMonthKey(month)}
          </button>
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
                  <button type="button" onClick={openManual} disabled={busy}>
                    手動追加
                  </button>
                  <button type="button" onClick={() => void askDelete()} disabled={busy || !selectedId}>
                    削除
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

      {monthPickerOpen ? (
        <MonthPickerDialog
          monthKey={month}
          onClose={() => setMonthPickerOpen(false)}
          onSelect={(nextMonth) => {
            setMonthPickerOpen(false);
            setMonth(nextMonth);
          }}
        />
      ) : null}

      {deleteTarget && deletePreview ? (
        <div className="service-records-confirm" role="presentation" onClick={() => !busy && closeDelete()}>
          <div
            className="service-records-confirm-box"
            role="dialog"
            aria-modal="true"
            aria-label="実績の削除確認"
            onClick={(event) => event.stopPropagation()}
          >
            {deleteStep === "choose" ? (
              <>
                <p>カレンダーの予定も一緒に削除しますか？</p>
                <p className="service-records-confirm-note">
                  {deletePreview.workDate || "日付なし"} ／ {deletePreview.companyName || "お客様名なし"} ／{" "}
                  {deletePreview.equipmentName || "機械なし"}
                  {deletePreview.machineNumber ? ` ${deletePreview.machineNumber}` : ""}
                </p>
                <button type="button" onClick={() => void confirmDelete("record")} disabled={busy}>
                  いいえ（サービス実績のみ削除）
                </button>
                <button type="button" onClick={() => setDeleteStep("calendar")} disabled={busy}>
                  はい（両方削除）
                </button>
                <button type="button" onClick={closeDelete} disabled={busy}>
                  キャンセル
                </button>
              </>
            ) : null}
            {deleteStep === "record" ? (
              <>
                <p>本当に削除しますか？</p>
                <p className="service-records-confirm-note">
                  サービス実績のみ削除します。カレンダーの予定は残ります。
                  {deletePreview.calendarBlockReason ? ` ${deletePreview.calendarBlockReason}` : ""}
                </p>
                <p className="service-records-confirm-note">
                  {deletePreview.workDate || "日付なし"} ／ {deletePreview.companyName || "お客様名なし"} ／{" "}
                  {deletePreview.equipmentName || "機械なし"}
                  {deletePreview.machineNumber ? ` ${deletePreview.machineNumber}` : ""}
                  ／ 対象 {deletePreview.recordCount} 件
                </p>
                <button type="button" onClick={() => void confirmDelete("record")} disabled={busy}>
                  削除する
                </button>
                <button type="button" onClick={closeDelete} disabled={busy}>
                  キャンセル
                </button>
              </>
            ) : null}
            {deleteStep === "calendar" ? (
              <>
                <p>本当に削除しますか？ サービス実績だけでなく、カレンダーの予定も削除されます。</p>
                <p className="service-records-confirm-note">
                  日付: {deletePreview.calendarDate || deletePreview.workDate || "日付なし"}
                </p>
                <p className="service-records-confirm-note">
                  お客様名: {deletePreview.calendarCustomer || deletePreview.companyName || "お客様名なし"}
                </p>
                <p className="service-records-confirm-note">
                  機械情報:{" "}
                  {deletePreview.calendarMachines.length > 0
                    ? deletePreview.calendarMachines.join("、")
                    : deletePreview.equipmentName || "機械なし"}
                </p>
                <p className="service-records-confirm-note">
                  対象件数: 実績 {deletePreview.recordCount} 件、カレンダー {deletePreview.calendarCount} 件
                </p>
                {deletePreview.otherMachineCount > 0 ? (
                  <p className="service-records-confirm-note">
                    同じ予定の他の機械 {deletePreview.otherMachineCount} 台は残します。この機械だけカレンダーから外します。
                  </p>
                ) : null}
                {deletePreview.otherSeriesDayCount > 0 ? (
                  <p className="service-records-confirm-note">
                    複数日程の他の日 {deletePreview.otherSeriesDayCount} 件は削除しません。
                  </p>
                ) : null}
                <button type="button" onClick={() => void confirmDelete("record_and_calendar")} disabled={busy}>
                  本当に削除する
                </button>
                <button type="button" onClick={closeDelete} disabled={busy}>
                  キャンセル
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      {editing ? (
        <div
          className="service-records-edit-overlay"
          role="presentation"
          onClick={() => cancelEdit()}
        >
          <div
            className="service-records-edit-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`${columnLabel(editing.key)}を編集`}
            onClick={(event) => event.stopPropagation()}
          >
            <p className="service-records-edit-title">{columnLabel(editing.key)}</p>
            {(() => {
              const row = rows.find((item) => item.id === editing.id);
              if (!row) return null;
              return (
                <p className="service-records-edit-meta">
                  {displayWorkDate(row) || "日付なし"} ／ {row.company_name || "お客様名なし"} ／{" "}
                  {machineInfo(row)}
                </p>
              );
            })()}
            {optionsFor(editing.key) ? (
              <select
                ref={(node) => {
                  editInputRef.current = node;
                }}
                value={editing.value}
                onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              >
                <option value="">（未選択）</option>
                {optionsFor(editing.key)?.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : isLongTextKey(editing.key) ? (
              <textarea
                ref={(node) => {
                  editInputRef.current = node;
                }}
                value={editing.value}
                rows={5}
                onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              />
            ) : (
              <input
                ref={(node) => {
                  editInputRef.current = node;
                }}
                type={editing.key === "work_date" ? "date" : "text"}
                value={editing.value}
                onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              />
            )}
            {editing.key === "slip_number" ? (
              <div className="service-records-slip-marks">
                <button
                  type="button"
                  className={editing.slipMark === "diagonal" ? "is-active" : ""}
                  onClick={() =>
                    setEditing({
                      ...editing,
                      slipMark: editing.slipMark === "diagonal" ? "" : "diagonal",
                    })
                  }
                  disabled={busy}
                >
                  ＼
                </button>
                <button
                  type="button"
                  className={`is-yellow${editing.slipMark === "yellow" ? " is-active" : ""}`}
                  onClick={() =>
                    setEditing({
                      ...editing,
                      slipMark: editing.slipMark === "yellow" ? "" : "yellow",
                    })
                  }
                  disabled={busy}
                >
                  黄色
                </button>
              </div>
            ) : null}
            <div className="service-records-edit-actions">
              <button type="button" onClick={() => void confirmEdit()} disabled={busy}>
                確定
              </button>
              <button type="button" onClick={cancelEdit} disabled={busy}>
                キャンセル
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {manualDraft ? (
        <section className="service-records-manual" aria-label="手動追加">
          <p className="service-records-manual-title">手動追加（カレンダーに紐づかない実績）</p>
          <div className="service-records-manual-grid">
            {SERVICE_RECORD_COLUMNS.map((col) => {
              const options = optionsFor(col.key as ServiceRecordEditableKey);
              return (
                <label key={col.key}>
                  <span>{col.label}</span>
                  {col.key === "facility_name" ? (
                    <input value="" disabled readOnly />
                  ) : col.key === "work_date" ? (
                    <input
                      type="date"
                      value={manualDraft.work_date}
                      onChange={(event) =>
                        setManualDraft((current) =>
                          current ? { ...current, work_date: event.target.value } : current
                        )
                      }
                    />
                  ) : options ? (
                    <select
                      value={manualDraft[col.key]}
                      onChange={(event) =>
                        setManualDraft((current) =>
                          current ? { ...current, [col.key]: event.target.value } : current
                        )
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
                      value={manualDraft[col.key]}
                      onChange={(event) =>
                        setManualDraft((current) =>
                          current ? { ...current, [col.key]: event.target.value } : current
                        )
                      }
                    />
                  )}
                </label>
              );
            })}
          </div>
          <div className="service-records-manual-actions">
            <button type="button" onClick={() => void saveManual()} disabled={busy}>
              保存
            </button>
            <button type="button" onClick={cancelManual} disabled={busy}>
              キャンセル
            </button>
          </div>
        </section>
      ) : null}

      <div className="service-records-scroll" ref={scrollRef}>
        <table className="service-records-table">
          <colgroup>
            <col className="col-date" />
            <col className="col-company" />
            <col className="col-equipment" />
            <col className="col-machine" />
            <col className="col-facility" />
            <col className="col-category" />
            <col className="col-work" />
            <col className="col-hours" />
            <col className="col-contact" />
            <col className="col-workers" />
            <col className="col-report" />
            <col className="col-spass" />
            <col className="col-slip" />
            <col className="col-notes" />
          </colgroup>
          <thead>
            <tr>
              {SERVICE_RECORD_COLUMNS.map((col) => (
                <th
                  key={col.key}
                  className={
                    (SERVICE_RECORD_INPUT_HEADERS as readonly string[]).includes(col.key)
                      ? "is-input-header"
                      : undefined
                  }
                >
                  {col.label}
                </th>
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
                const trial = isServiceRecordTrialOrClaim(row.category);
                const future = isFutureServiceRecordDate(row, today);
                return (
                  <tr
                    key={row.id}
                    className={`${trial ? "is-trial" : ""}${
                      future ? " is-future" : ""
                    }${row.record_status === "deleted" ? " is-deleted" : ""}${
                      index === 0 ? " is-group-start" : ""
                    }${selectedId === row.id ? " is-selected" : ""}`}
                    onClick={() => setSelectedId(row.id)}
                  >
                    {index === 0 ? (
                      <td
                        rowSpan={merge ? group.rows.length : 1}
                        className={`is-merged${canEdit && canEditKey(row, "work_date") ? " is-editable" : ""}`}
                        onClick={() => startEdit(row, "work_date")}
                      >
                        {displayWorkDate(row)}
                      </td>
                    ) : null}
                    {index === 0 ? (
                      <td
                        rowSpan={merge ? group.rows.length : 1}
                        className={`is-merged is-company${
                          canEdit && canEditKey(row, "company_name") ? " is-editable" : ""
                        }`}
                        onClick={() => startEdit(row, "company_name")}
                      >
                        {row.company_name}
                      </td>
                    ) : null}
                    {SERVICE_RECORD_COLUMNS.slice(2).map((col) => {
                      const editable = canEditKey(row, col.key);
                      const wrap = col.key === "work_content" || col.key === "notes";
                      return (
                        <td
                          key={col.key}
                          className={`${editable && canEdit ? "is-editable" : ""}${
                            wrap ? " is-wrap" : ""
                          }${col.key === "spass_status" ? " is-spass-cell" : ""}${
                            col.key === "spass_status" && pink ? " is-spass-confirmed" : ""
                          }${col.key === "slip_number" ? " is-slip-cell" : ""}${
                            col.key === "slip_number" && row.slip_mark === "diagonal" ? " is-slip-diagonal" : ""
                          }${col.key === "slip_number" && row.slip_mark === "yellow" ? " is-slip-yellow" : ""}`}
                          onClick={() => startEdit(row, col.key)}
                        >
                          {col.key === "slip_number" && row.slip_mark === "diagonal"
                            ? ""
                            : String(row[col.key] ?? "")}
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
