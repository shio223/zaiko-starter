"use client";

import { useCallback, useEffect, useState } from "react";
import { MemberFixedOffEditor } from "@/components/schedule/MemberFixedOffEditor";
import { NameMagnet } from "@/components/schedule/NameMagnet";
import type { FixedOffRule } from "@/lib/schedule/fixed-off";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { fetchDayInfoInRange, saveMemberFixedOff } from "@/lib/supabase/schedule-day-info";
import {
  createScheduleMember,
  fetchScheduleMembers,
  updateScheduleMember,
} from "@/lib/supabase/schedules";
import type { ScheduleMember } from "@/lib/types/schedule";
import { compareMembers } from "@/lib/utils/schedule";
import { todayDateKey } from "@/lib/utils/schedule-date";

const SMALL_BUTTON_CLASS =
  "min-h-14 rounded-xl border-2 border-slate-300 bg-white px-4 text-xl font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-40";

/** 社員マスタ（予定の担当者の選択肢） */
export function MemberMasterPanel() {
  const [members, setMembers] = useState<ScheduleMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [fixedOffs, setFixedOffs] = useState<FixedOffRule[]>([]);
  const [fixedOffSupported, setFixedOffSupported] = useState(true);
  const [fixedOffError, setFixedOffError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isSupabaseConfigured()) {
      setError("Supabase の接続設定がありません（.env.local を確認してください）。");
      setLoading(false);
      return;
    }
    try {
      const today = todayDateKey();
      const [loaded, dayInfo] = await Promise.all([
        fetchScheduleMembers(),
        fetchDayInfoInRange(today, today).catch((err: unknown) => {
          setFixedOffError(err instanceof Error ? err.message : "固定休曜日を読み込めませんでした。");
          return null;
        }),
      ]);
      setMembers([...loaded].sort(compareMembers));
      if (dayInfo) {
        setFixedOffs(dayInfo.fixedOffs);
        setFixedOffSupported(dayInfo.fixedOffSupported);
        setFixedOffError(null);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "読み込みに失敗しました。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存できませんでした。");
    } finally {
      setBusy(false);
    }
  };

  const nameExists = (name: string, excludeId?: string) =>
    members.some((member) => member.id !== excludeId && member.name === name);

  const handleAdd = () => {
    const name = newName.trim();
    if (!name) {
      setError("名前を入力してください。");
      return;
    }
    if (nameExists(name)) {
      setError(`「${name}」さんはすでに登録されています。重複登録はできません。`);
      return;
    }
    const nextOrder = members.reduce((max, member) => Math.max(max, member.display_order), 0) + 10;
    void run(async () => {
      await createScheduleMember(name, nextOrder);
      setNewName("");
    });
  };

  const handleRename = (member: ScheduleMember) => {
    const name = editingName.trim();
    if (!name) {
      setError("名前を入力してください。");
      return;
    }
    if (name === member.name) {
      setEditingId(null);
      return;
    }
    if (nameExists(name, member.id)) {
      setError(`「${name}」さんはすでに登録されています。別の名前にしてください。`);
      return;
    }
    void run(async () => {
      await updateScheduleMember(member.id, { name });
      setEditingId(null);
    });
  };

  /** 並びを入れ替え、10刻みで振り直す（変わった人だけ更新） */
  const handleMove = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= members.length) {
      return;
    }
    const reordered = [...members];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    void run(async () => {
      for (const [position, member] of reordered.entries()) {
        const order = (position + 1) * 10;
        if (member.display_order !== order) {
          await updateScheduleMember(member.id, { display_order: order });
        }
      }
    });
  };

  const handleToggleActive = (member: ScheduleMember) => {
    void run(() => updateScheduleMember(member.id, { is_active: !member.is_active }));
  };

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="mb-2 text-3xl font-bold sm:text-4xl">社員マスタ</h1>
      <p className="mb-5 text-xl text-slate-700">
        ここに登録した人が、休み希望・月間予定・今日の配置・検定／研修・突発対応など、すべての担当者選択リストに出ます。
        <br />
        「非表示」にした人は選択肢に出なくなります（これまでの予定には名前が残ります）。同じ名前の重複登録はできません。
        固定休みは社員ごとに曜日と適用開始日を保存します。似た名前の別人には適用しません。
      </p>

      {fixedOffError && (
        <p className="mb-4 rounded-xl bg-amber-100 px-4 py-3 text-lg font-bold text-amber-950" role="status">
          {fixedOffError}
        </p>
      )}

      <div className="mb-5 flex flex-wrap items-stretch gap-3 rounded-2xl border-2 border-emerald-200 bg-white p-4">
        <label htmlFor="new-member-name" className="w-full text-xl font-bold">
          新しい人を追加
        </label>
        <input
          id="new-member-name"
          type="text"
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              handleAdd();
            }
          }}
          placeholder="名前（例：山田）"
          className="min-h-14 min-w-0 flex-1 rounded-xl border-2 border-slate-300 px-4 py-3 text-xl focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
        />
        <button
          type="button"
          onClick={handleAdd}
          disabled={busy}
          className="min-h-14 rounded-xl bg-emerald-700 px-6 text-2xl font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
        >
          追加する
        </button>
      </div>

      {error && (
        <p className="mb-4 rounded-xl bg-red-100 px-4 py-3 text-xl font-bold text-red-800" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="py-10 text-center text-2xl text-slate-500">読み込み中…</p>
      ) : members.length === 0 ? (
        !error && <p className="py-10 text-center text-2xl text-slate-500">まだ誰も登録されていません</p>
      ) : (
        <ul className="space-y-3">
          {members.map((member, index) => {
            const editing = editingId === member.id;
            return (
              <li
                key={member.id}
                className={`flex flex-wrap items-center gap-3 rounded-2xl border-2 p-3 sm:p-4 ${
                  member.is_active
                    ? "border-slate-300 bg-white"
                    : "border-slate-300 border-dashed bg-slate-100"
                }`}
              >
                <span className="w-10 text-center text-xl font-bold text-slate-500">{index + 1}</span>

                {editing ? (
                  <>
                    <input
                      type="text"
                      value={editingName}
                      onChange={(event) => setEditingName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                          handleRename(member);
                        }
                      }}
                      aria-label="新しい名前"
                      autoFocus
                      className="min-w-0 flex-1 rounded-xl border-2 border-blue-500 px-4 py-2 text-xl focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleRename(member)}
                      disabled={busy}
                      className="min-h-14 rounded-xl bg-emerald-700 px-5 text-xl font-bold text-white disabled:opacity-60"
                    >
                      保存
                    </button>
                    <button type="button" onClick={() => setEditingId(null)} className={SMALL_BUTTON_CLASS}>
                      キャンセル
                    </button>
                  </>
                ) : (
                  <>
                    <div className={`flex min-w-0 flex-1 items-center gap-3 ${member.is_active ? "" : "opacity-70"}`}>
                      <NameMagnet member={member} size="md" />
                      {!member.is_active && (
                        <span className="rounded-lg bg-slate-500 px-2 py-1 text-lg font-bold text-white">
                          非表示
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(member.id);
                        setEditingName(member.name);
                      }}
                      disabled={busy}
                      className={SMALL_BUTTON_CLASS}
                    >
                      編集
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMove(index, -1)}
                      disabled={busy || index === 0}
                      aria-label={`${member.name}さんを上へ`}
                      className={SMALL_BUTTON_CLASS}
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMove(index, 1)}
                      disabled={busy || index === members.length - 1}
                      aria-label={`${member.name}さんを下へ`}
                      className={SMALL_BUTTON_CLASS}
                    >
                      ▼
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleActive(member)}
                      disabled={busy}
                      className={`min-h-14 rounded-xl border-2 px-4 text-xl font-bold disabled:opacity-40 ${
                        member.is_active
                          ? "border-slate-400 bg-white text-slate-700 hover:bg-slate-50"
                          : "border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800"
                      }`}
                    >
                      {member.is_active ? "非表示にする" : "表示にもどす"}
                    </button>
                  </>
                )}
                <div className="basis-full border-t border-slate-200 pt-3">
                  <MemberFixedOffEditor
                    memberId={member.id}
                    rule={fixedOffs.find((item) => item.member_id === member.id)}
                    supported={fixedOffSupported}
                    busy={busy}
                    onSave={(id, weekdays, effectiveFrom) => {
                      if (weekdays.length > 0 && !effectiveFrom) {
                        setError("適用開始日を指定してください。");
                        return;
                      }
                      void run(async () => {
                        await saveMemberFixedOff(id, weekdays, effectiveFrom);
                      });
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
