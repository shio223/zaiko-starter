"use client";

import { useEffect, useState } from "react";
import {
  FIXED_OFF_WEEKDAY_LABELS,
  formatFixedOffWeekdays,
  type FixedOffRule,
} from "@/lib/schedule/fixed-off";
import { todayDateKey } from "@/lib/utils/schedule-date";

type MemberFixedOffEditorProps = {
  memberId: string;
  rule: FixedOffRule | undefined;
  supported: boolean;
  busy: boolean;
  onSave: (memberId: string, weekdays: number[], effectiveFrom: string | null) => void;
};

/** 社員IDに対する固定休曜日。名前では判定しない */
export function MemberFixedOffEditor({
  memberId,
  rule,
  supported,
  busy,
  onSave,
}: MemberFixedOffEditorProps) {
  const [days, setDays] = useState<number[]>(rule?.off_weekdays ?? []);
  const [from, setFrom] = useState(rule?.effective_from ?? todayDateKey());

  useEffect(() => {
    setDays(rule?.off_weekdays ?? []);
    setFrom(rule?.effective_from ?? todayDateKey());
  }, [memberId, rule]);

  if (!supported) {
    return (
      <p className="text-base text-slate-600">固定休曜日は、データベースの準備後に保存できます。</p>
    );
  }

  const toggle = (day: number) => {
    setDays((current) =>
      current.includes(day) ? current.filter((item) => item !== day) : [...current, day].sort((a, b) => a - b)
    );
  };

  return (
    <div>
      <p className="mb-2 text-base font-bold text-slate-700">
        固定休み（終日）　現在：{formatFixedOffWeekdays(rule?.off_weekdays ?? [])}
        {rule ? `　開始 ${rule.effective_from}` : ""}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {FIXED_OFF_WEEKDAY_LABELS.map((label, day) => {
          const selected = days.includes(day);
          return (
            <button
              key={label}
              type="button"
              aria-pressed={selected}
              disabled={busy}
              onClick={() => toggle(day)}
              className={`min-h-12 min-w-12 rounded-xl border-2 px-3 text-xl font-bold ${
                selected
                  ? "border-slate-700 bg-slate-700 text-white"
                  : "border-slate-300 bg-white text-slate-800"
              }`}
            >
              {label}
            </button>
          );
        })}
        <label className="flex items-center gap-2 text-lg font-bold text-slate-800">
          適用開始日
          <input
            type="date"
            value={from}
            disabled={busy}
            onChange={(event) => setFrom(event.target.value)}
            className="min-h-12 rounded-xl border-2 border-slate-300 px-3 text-lg"
          />
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={() => onSave(memberId, days, days.length > 0 ? from : null)}
          className="min-h-12 rounded-xl bg-slate-800 px-4 text-xl font-bold text-white disabled:opacity-60"
        >
          固定休みを保存
        </button>
      </div>
      <p className="mt-2 text-base text-slate-600">
        選んだ曜日は終日休みです。この日だけ出勤にする操作は、今日の配置の休み欄から行えます。有給・午前休・午後休とは別に保存します。
      </p>
    </div>
  );
}
