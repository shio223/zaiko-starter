import type { ScheduleMember } from "@/lib/types/schedule";
import { magnetColorClass } from "@/lib/utils/schedule";

type NameMagnetProps = {
  member: Pick<ScheduleMember, "id" | "name">;
  size?: "lg" | "md";
  /** 名前の横の小さな印（休み希望の「希望」、休み希望なのに予定に入っている「⚠休み希望」） */
  badge?: { label: string; tone: "request" | "warn" };
};

const SIZE_CLASSES = {
  lg: "min-h-12 px-4 py-2 text-2xl md:min-h-14 md:px-5 md:text-3xl",
  md: "min-h-11 px-4 py-1.5 text-xl",
} as const;

const BADGE_CLASSES = {
  request: "bg-red-600 text-white",
  warn: "bg-amber-400 text-red-800 ring-1 ring-red-600",
} as const;

/** ホワイトボードの名前マグネット風の社員名ラベル */
export function NameMagnet({ member, size = "lg", badge }: NameMagnetProps) {
  return (
    <span
      className={`inline-flex max-w-full items-center break-words rounded-full border-2 font-bold leading-tight shadow-sm ${SIZE_CLASSES[size]} ${magnetColorClass(member.id)}`}
    >
      {member.name}
      {badge && (
        <span
          className={`ml-2 shrink-0 rounded px-1.5 py-0.5 text-xs font-bold leading-none ${BADGE_CLASSES[badge.tone]}`}
        >
          {badge.label}
        </span>
      )}
    </span>
  );
}
