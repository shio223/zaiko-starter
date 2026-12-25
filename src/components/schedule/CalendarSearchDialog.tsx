"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { authedFetch } from "@/lib/api/authed-fetch";
import { CASE_OWNERS } from "@/lib/schedule/case-owner";
import type { CalendarSearchHit } from "@/lib/schedule/calendar-search";
import { fetchScheduleMembers } from "@/lib/supabase/schedules";
import type { ScheduleMember } from "@/lib/types/schedule";
import { formatFullDate, isValidDateKey } from "@/lib/utils/schedule-date";

function searchDateLabel(workDate: string): string {
  return isValidDateKey(workDate) ? formatFullDate(workDate) : workDate;
}

function searchField(value: string): string {
  return value.trim() || "―";
}

export function CalendarSearchDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [company, setCompany] = useState("");
  const [memberValue, setMemberValue] = useState("");
  const [members, setMembers] = useState<ScheduleMember[]>([]);
  const [hits, setHits] = useState<CalendarSearchHit[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    void fetchScheduleMembers()
      .then((rows) => setMembers(rows.filter((row) => row.is_active)))
      .catch(() => setMembers([]));
  }, []);

  const runSearch = useCallback(
    async (nextPage: number, append: boolean) => {
      const companyQuery = company.trim();
      if (!companyQuery && !memberValue) {
        setError("会社名または担当者を指定してください。");
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (companyQuery) params.set("company", companyQuery);
        if (memberValue.startsWith("name:")) params.set("member_name", memberValue.slice(5));
        else if (memberValue) params.set("member_id", memberValue);
        params.set("page", String(nextPage));
        const res = await authedFetch(`/api/bff/schedules/search?${params.toString()}`);
        const body = (await res.json()) as {
          data?: CalendarSearchHit[];
          has_more?: boolean;
          total?: number;
          error?: string;
        };
        if (!res.ok) {
          setError(body.error || "検索できませんでした。");
          return;
        }
        const nextHits = body.data ?? [];
        setHits((current) => (append ? [...current, ...nextHits] : nextHits));
        setHasMore(Boolean(body.has_more));
        setTotal(Number(body.total ?? nextHits.length));
        setPage(nextPage);
        setSearched(true);
      } catch {
        setError("検索できませんでした。");
      } finally {
        setBusy(false);
      }
    },
    [company, memberValue]
  );

  const openHit = (hit: CalendarSearchHit) => {
    const params = new URLSearchParams();
    params.set("date", hit.work_date);
    params.set("open", hit.open_id);
    if (typeof window !== "undefined") {
      const current = new URLSearchParams(window.location.search);
      if (current.get("display") === "always") params.set("display", "always");
    }
    onClose();
    router.push(`/schedule?${params.toString()}`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="予定を検索"
        className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl border-2 border-sky-700 bg-white p-4 shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between">
          <p className="text-xl font-bold text-slate-900">予定を検索</p>
          <button
            type="button"
            onClick={onClose}
            className="min-h-10 rounded-xl border-2 border-slate-400 bg-white px-3 text-sm font-bold text-slate-700"
          >
            閉じる
          </button>
        </div>
        <label htmlFor="calendar-search-company" className="mb-1 block text-base font-bold text-slate-800">
          会社名・お客様名・出頭先
        </label>
        <input
          id="calendar-search-company"
          value={company}
          onChange={(event) => setCompany(event.target.value)}
          className="mb-3 w-full rounded-xl border-2 border-slate-300 px-3 py-2 text-lg"
          placeholder="部分一致で検索"
        />
        <label htmlFor="calendar-search-member" className="mb-1 block text-base font-bold text-slate-800">
          担当者（作業者・ハンコ担当者）
        </label>
        <select
          id="calendar-search-member"
          value={memberValue}
          onChange={(event) => setMemberValue(event.target.value)}
          className="mb-3 w-full rounded-xl border-2 border-slate-300 px-3 py-2 text-lg"
        >
          <option value="">（指定しない）</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
          {CASE_OWNERS.filter((name) => !members.some((member) => member.name.trim() === name)).map((name) => (
            <option key={`hanko:${name}`} value={`name:${name}`}>
              {name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy}
          onClick={() => void runSearch(1, false)}
          className="mb-3 min-h-12 rounded-xl border-2 border-sky-800 bg-sky-700 px-4 text-lg font-bold text-white disabled:opacity-60"
        >
          {busy ? "検索中…" : "検索"}
        </button>
        {error ? <p className="mb-2 text-base font-bold text-red-700">{error}</p> : null}
        {searched ? (
          <p className="mb-2 text-sm font-bold text-slate-600">
            {total}件（新しい日付順）
          </p>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto">
          {hits.map((hit) => (
            <button
              key={hit.key}
              type="button"
              onClick={() => openHit(hit)}
              className="mb-2 w-full rounded-xl border-2 border-slate-200 bg-slate-50 px-3 py-2 text-left hover:bg-sky-50"
            >
              <p className="text-base font-bold text-blue-700">{searchDateLabel(hit.work_date)}</p>
              <p className="text-base font-bold text-slate-900">{hit.company_name || "（名称なし）"}</p>
              <p className="text-sm text-slate-700">設備名：{searchField(hit.facility_name)}</p>
              <p className="flex flex-wrap gap-x-3 text-sm text-slate-700">
                <span>機械型式：{searchField(hit.equipment_name)}</span>
                <span>機械番号：{searchField(hit.machine_number)}</span>
              </p>
              <p className="text-sm text-slate-700">作業内容：{searchField(hit.work_content)}</p>
              <p className="flex flex-wrap gap-x-3 text-sm text-slate-700">
                <span>作業者：{searchField(hit.workers)}</span>
                <span>ハンコ担当者：{searchField(hit.case_owner)}</span>
              </p>
            </button>
          ))}
          {searched && hits.length === 0 && !busy ? (
            <p className="text-base text-slate-600">該当する予定はありません。</p>
          ) : null}
        </div>
        {hasMore ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void runSearch(page + 1, true)}
            className="mt-3 min-h-12 rounded-xl border-2 border-slate-400 bg-white px-4 text-lg font-bold text-slate-800 disabled:opacity-60"
          >
            さらに表示
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SearchNavIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-3.5 w-3.5 shrink-0 sm:h-5 sm:w-5 md:h-7 md:w-7">
      <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M16 16l5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function CalendarSearchButton({
  className,
  onClick,
}: {
  className: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-0.5 ${className}`}
      aria-label="予定を検索"
      title="予定を検索"
    >
      <SearchNavIcon />
      <span>検索</span>
    </button>
  );
}
