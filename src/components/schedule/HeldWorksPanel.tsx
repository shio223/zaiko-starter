"use client";

import { useCallback, useEffect, useState } from "react";
import { EquipmentIdentityChip } from "@/components/schedule/FacilityNameChip";
import { ScheduleFormDialog } from "@/components/schedule/ScheduleFormDialog";
import { authedFetch } from "@/lib/api/authed-fetch";
import { getEquipmentUnits } from "@/lib/schedule/equipment-units";
import { heldAsSchedule, heldMonthBadge, promoteDatesError, promoteWorkDates, type HeldWork, type HeldWorkInput } from "@/lib/schedule/held-work";
import { publishCopiedTicket } from "@/lib/schedule/ticket-clipboard";
import { fetchScheduleMembers } from "@/lib/supabase/schedules";
import { scheduleTitle, type ScheduleMember } from "@/lib/types/schedule";

function summary(work: HeldWork): string {
  const unit = work.equipment_units[0];
  const parts = [work.customer_name, work.site_name, unit?.equipment_name, unit?.inspection_type].filter(
    (part) => part && part.trim()
  );
  return parts.join(" / ") || "（内容未入力）";
}

export function HeldWorksPanel({ readOnly, onClose }: { readOnly: boolean; onClose: () => void }) {
  const [ready, setReady] = useState(true);
  const [works, setWorks] = useState<HeldWork[]>([]);
  const [members, setMembers] = useState<ScheduleMember[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<HeldWork | null | "new">(null);
  const [confirming, setConfirming] = useState<HeldWork | null>(null);
  const [multi, setMulti] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toast, setToast] = useState(false);

  const load = useCallback(async () => {
    const res = await authedFetch("/api/bff/held-works");
    if (!res.ok) {
      setError("保留工事を表示できません。");
      return;
    }
    const body = (await res.json()) as { ready?: boolean; data?: HeldWork[] };
    setReady(body.ready !== false);
    setWorks(body.data ?? []);
  }, []);

  useEffect(() => {
    void load().catch(() => setError("保留工事を表示できません。"));
    void fetchScheduleMembers()
      .then(setMembers)
      .catch(() => setMembers([]));
  }, [load]);

  const copyWork = useCallback((work: HeldWork) => {
    if (readOnly) return;
    publishCopiedTicket(heldAsSchedule(work));
    setSelectedId(work.id);
    setToast(true);
    window.setTimeout(() => setToast(false), 1600);
  }, [readOnly]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      if (event.key === "Escape") {
        setSelectedId(null);
        return;
      }
      if (readOnly || editing || confirming) return;
      const meta = event.ctrlKey || event.metaKey;
      if (!meta || event.altKey || event.key.toLowerCase() !== "c") return;
      const work = works.find((item) => item.id === selectedId);
      if (!work) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      copyWork(work);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirming, copyWork, editing, readOnly, selectedId, works]);

  const saveHeld = async (input: HeldWorkInput) => {
    const id = editing && editing !== "new" ? editing.id : "";
    const res = await authedFetch(id ? `/api/bff/held-works/${id}` : "/api/bff/held-works", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(input),
    });
    const body = (await res.json()) as { error?: string };
    if (!res.ok) throw new Error(body.error || "保存できませんでした。");
    setEditing(null);
    await load();
  };

  const remove = async (work: HeldWork, alreadyConfirmed = false) => {
    if (!alreadyConfirmed && !window.confirm("この保留工事を削除しますか？")) return;
    const res = await authedFetch(`/api/bff/held-works/${work.id}`, { method: "DELETE" });
    if (!res.ok) {
      setError("削除できませんでした。");
      if (alreadyConfirmed) throw new Error("削除できませんでした。");
      return;
    }
    await load();
  };

  const promote = async () => {
    if (!confirming || busy) return;
    const dates = promoteWorkDates(start, multi ? end : start, multi);
    const invalid = promoteDatesError(dates);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/bff/held-works/${confirming.id}/promote`, {
        method: "POST",
        body: JSON.stringify({ start, end: multi ? end : start, multi }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(body.error || "カレンダーへ登録できませんでした。保留工事はそのまま残しています。");
        setBusy(false);
        return;
      }
      setConfirming(null);
      setBusy(false);
      window.dispatchEvent(new Event("zaiko-schedule-refresh"));
      await load();
    } catch {
      setError("カレンダーへ登録できませんでした。保留工事はそのまま残しています。");
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/40 sm:items-center sm:p-4">
      <div className="flex h-full w-full max-w-lg flex-col bg-white sm:h-[80vh] sm:rounded-2xl sm:shadow-xl">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <h2 className="text-lg font-bold text-slate-900">保留工事</h2>
          <button type="button" onClick={onClose} className="min-h-10 rounded-lg border-2 border-slate-300 px-3 text-sm font-bold">
            閉じる
          </button>
        </div>
        {!ready && (
          <p className="bg-amber-100 px-3 py-2 text-sm font-bold text-amber-950">
            保留工事の準備ができていません。データベースの準備後に使えます。
          </p>
        )}
        {error && <p className="bg-red-100 px-3 py-2 text-sm font-bold text-red-800">{error}</p>}
        {toast && <p className="bg-blue-100 px-3 py-2 text-sm font-bold text-blue-900">コピーしました</p>}
        <div className="border-b border-slate-200 px-3 py-2">
          {!readOnly && (
            <button
              type="button"
              onClick={() => setEditing("new")}
              className="min-h-11 w-full rounded-lg border-2 border-sky-800 bg-sky-800 text-sm font-bold text-white"
            >
              ＋保留工事を追加
            </button>
          )}
          {readOnly && <p className="text-sm font-bold text-slate-600">閲覧専用のため、登録や変更はできません。</p>}
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
          {works.length === 0 && <p className="text-sm text-slate-600">保留中の工事はありません。</p>}
          {works.map((work) => {
            const heading = scheduleTitle(heldAsSchedule(work));
            const units = getEquipmentUnits(heldAsSchedule(work));
            const dual = units.length >= 2;
            const detail = [work.customer_name, work.site_name]
              .map((part) => part?.trim() ?? "")
              .filter((part) => part && part !== heading)
              .join(" / ");
            const scheduleChanged = Boolean(
              work.schedule_changed || units.some((unit) => unit.schedule_changed)
            );
            const scheduleChangedReason =
              work.schedule_changed_reason ||
              units.find((unit) => unit.schedule_changed)?.schedule_changed_reason ||
              "";
            const monthBadge = heldMonthBadge(work.preferred_month);
            const flagCount = (monthBadge ? 1 : 0) + (work.parts_waiting ? 1 : 0) + (scheduleChanged ? 1 : 0);
            return (
            <article
              key={work.id}
              className={`relative min-w-0 rounded-xl border-2 bg-slate-50 p-3 ${selectedId === work.id ? "border-blue-600" : "border-slate-200"}`}
              onClick={() => setSelectedId(work.id)}
            >
              {flagCount > 0 && (
                <span className="absolute right-2 top-2 flex flex-col items-end gap-0.5">
                  {monthBadge && (
                    <span className="rounded bg-blue-100 px-1 text-[11px] font-bold text-blue-900">
                      {monthBadge}
                    </span>
                  )}
                  {work.parts_waiting && (
                    <span className="rounded bg-orange-100 px-1 text-[11px] font-bold text-orange-900">部品待ち</span>
                  )}
                  {scheduleChanged && (
                    <span className="rounded bg-green-600 px-1 text-[11px] font-bold text-white">予定変更</span>
                  )}
                </span>
              )}
              <div
                className={flagCount > 0 ? "pr-16" : undefined}
                style={flagCount > 0 ? { minHeight: flagCount * 18 } : undefined}
              >
              <p className="min-w-0 max-w-full whitespace-normal break-words text-sm font-bold leading-snug text-slate-900">
                {work.is_tentative && (
                  <span className="mr-0.5 inline-block rounded border border-orange-400 bg-amber-100 px-0.5 text-[11px] font-bold text-orange-800">仮</span>
                )}
                {work.is_remaining && (
                  <span className="mr-0.5 inline-block rounded border border-red-600 bg-white px-0.5 text-[11px] font-bold text-red-700">残</span>
                )}
                {heading}
              </p>
              {detail && (
                <p className="mt-1 min-w-0 max-w-full whitespace-normal break-words text-xs text-slate-600">{detail}</p>
              )}
              {scheduleChanged && scheduleChangedReason.trim() ? (
                <p className="mt-1 text-[11px] font-bold text-green-800">
                  {scheduleChangedReason.trim()}
                </p>
              ) : null}
              </div>
              {units.map((unit) => {
                const workText = unit.inspection_type.trim();
                const name = unit.equipment_name.trim();
                const facility = (unit.facility_name ?? "").trim();
                if (!workText && !name && !facility) return null;
                return (
                  <div key={unit.unit_index} className="mt-1 flex w-full min-w-0 max-w-full flex-wrap items-start gap-x-1 text-[12px] leading-snug text-slate-900">
                    {workText ? (
                      <span className="min-w-0 whitespace-normal break-words font-bold text-red-700">
                        {dual ? `${unit.unit_index}台目 ` : ""}
                        {workText}
                      </span>
                    ) : null}
                    <EquipmentIdentityChip
                      facilityName={facility}
                      equipmentName={name}
                      sizeClass="text-[10px]"
                    />
                    {unit.schedule_changed ? (
                      <span className="inline-flex max-w-full flex-wrap items-baseline text-[10px] font-bold text-green-800">
                        <span className="rounded bg-green-100 px-0.5">予定変更</span>
                        {unit.schedule_changed_reason?.trim() ? (
                          <span className="ml-1 truncate">{unit.schedule_changed_reason.trim()}</span>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                );
              })}
              {work.case_owner && <p className="mt-1 text-xs text-slate-600">ハンコ: {work.case_owner}</p>}
              {!readOnly && (
                <div className="mt-2 flex flex-wrap gap-1">
                  <button type="button" className="min-h-10 rounded border border-slate-400 bg-white px-2 text-xs font-bold" onClick={() => setEditing(work)}>
                    編集
                  </button>
                  <button type="button" className="min-h-10 rounded border border-slate-400 bg-white px-2 text-xs font-bold" onClick={() => copyWork(work)}>
                    コピー
                  </button>
                  <button
                    type="button"
                    className="min-h-10 rounded border border-sky-700 bg-sky-50 px-2 text-xs font-bold text-sky-900"
                    onClick={() => {
                      setConfirming(work);
                      setMulti(false);
                      setStart("");
                      setEnd("");
                      setError(null);
                    }}
                  >
                    日程を確定
                  </button>
                  <button type="button" className="min-h-10 rounded border border-red-300 bg-white px-2 text-xs font-bold text-red-700" onClick={() => void remove(work)}>
                    削除
                  </button>
                </div>
              )}
            </article>
            );
          })}
        </div>
        {confirming && !readOnly && (
          <div className="border-t border-slate-200 bg-slate-50 px-3 py-3">
            <p className="text-sm font-bold">日程を確定: {summary(confirming)}</p>
            <p className="mt-1 text-xs text-slate-600">ハンコと担当者もカレンダーへ引き継ぎます。失敗したときは保留のまま残します。</p>
            <div className="mt-2 flex gap-2">
              <button type="button" className={`min-h-10 flex-1 rounded border-2 text-sm font-bold ${!multi ? "border-sky-800 bg-sky-800 text-white" : "border-slate-300 bg-white"}`} onClick={() => setMulti(false)}>
                1日予定
              </button>
              <button type="button" className={`min-h-10 flex-1 rounded border-2 text-sm font-bold ${multi ? "border-sky-800 bg-sky-800 text-white" : "border-slate-300 bg-white"}`} onClick={() => setMulti(true)}>
                複数日予定
              </button>
            </div>
            <label className="mt-2 block text-xs font-bold">
              {multi ? "開始日" : "日付"}
              <input type="date" value={start} onChange={(event) => setStart(event.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2 py-2 text-sm" />
            </label>
            {multi && (
              <label className="mt-2 block text-xs font-bold">
                終了日
                <input type="date" value={end} onChange={(event) => setEnd(event.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2 py-2 text-sm" />
              </label>
            )}
            <div className="mt-2 flex gap-2">
              <button type="button" disabled={busy} onClick={() => void promote()} className="min-h-10 flex-1 rounded bg-sky-800 text-sm font-bold text-white disabled:opacity-50">
                カレンダーへ登録
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirming(null)} className="min-h-10 rounded border border-slate-300 px-3 text-sm font-bold">
                キャンセル
              </button>
            </div>
          </div>
        )}
      </div>
      {editing && (
        <ScheduleFormDialog
          heldMode
          target={{
            date: "",
            entryType: "visit",
            schedule: editing === "new" ? undefined : heldAsSchedule(editing),
          }}
          members={members}
          loadedSchedules={[]}
          readOnly={readOnly}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
          onSaveHeld={saveHeld}
          onDeleteHeld={
            editing === "new"
              ? undefined
              : async () => {
                  await remove(editing, true);
                  setEditing(null);
                }
          }
        />
      )}
    </div>
  );
}
