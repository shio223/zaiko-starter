"use client";

import type { AssigneeOffNote } from "@/lib/schedule/assignee-day-status";

type AssigneePickButtonProps = {
  name: string;
  selected: boolean;
  offNotes: AssigneeOffNote[];
  /** 他の現場など。休みの札はここには入れない */
  placement: string | null;
  disabled?: boolean;
  selectedClassName: string;
  idleClassName: string;
  placementSelectedClassName: string;
  placementIdleClassName: string;
  nameClassName?: string;
  onClick: () => void;
};

/** 担当者カード。休みがある人は選択中でも薄いオレンジと休み文を残す */
export function AssigneePickButton({
  name,
  selected,
  offNotes,
  placement,
  disabled = false,
  selectedClassName,
  idleClassName,
  placementSelectedClassName,
  placementIdleClassName,
  nameClassName = "text-xl",
  onClick,
}: AssigneePickButtonProps) {
  const off = offNotes.length > 0;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      disabled={disabled}
      className={`flex min-h-16 flex-col items-center justify-center rounded-xl border-2 px-2 py-1.5 text-center ${
        off
          ? "border-orange-300 bg-orange-50 text-orange-950 hover:bg-orange-100"
          : selected
            ? selectedClassName
            : idleClassName
      }`}
    >
      <span className={`break-words font-bold leading-tight ${nameClassName}`}>
        {selected ? "✓ " : ""}
        {name}
      </span>
      {offNotes.map((note) => (
        <span key={note.label} className="mt-0.5 text-sm font-normal leading-tight text-orange-800">
          {note.label}
        </span>
      ))}
      {placement && (
        <span
          className={`mt-0.5 line-clamp-2 text-sm font-normal leading-tight ${
            off ? "text-slate-600" : selected ? placementSelectedClassName : placementIdleClassName
          }`}
        >
          {placement}
        </span>
      )}
    </button>
  );
}
