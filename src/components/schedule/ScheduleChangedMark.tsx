"use client";

import type { CSSProperties } from "react";

/** 予定変更の緑印。理由は下に短く出し、全文は予定詳細で確認する。 */
export function ScheduleChangedMark({
  changed,
  reason,
  className,
  style,
}: {
  changed?: boolean;
  reason?: string | null;
  className?: string;
  style?: CSSProperties;
}) {
  if (!changed) return null;
  const text = (reason ?? "").trim();
  return (
    <span className={`flex max-w-[6.5rem] flex-col items-end ${className ?? ""}`} style={style}>
      <span className="rounded bg-green-100 px-0.5 text-[10px] font-bold leading-tight text-green-800">
        予定変更
      </span>
      {text ? (
        <span
          className="mt-0.5 block w-full truncate text-right text-[10px] font-bold leading-tight text-green-800"
          title={text}
        >
          {text}
        </span>
      ) : null}
    </span>
  );
}
