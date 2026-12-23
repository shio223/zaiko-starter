import type { ScheduleMember } from "@/lib/types/schedule";
import { magnetColorClass } from "@/lib/utils/schedule";

type NameMagnetProps = {
  member: Pick<ScheduleMember, "id" | "name">;
  size?: "lg" | "md" | "sm" | "xs" | "phone" | "always" | "alwaysMid" | "alwaysMany";
  /** 指定時は ID 由来の色より優先（休み希望のオレンジはこちらより優先） */
  colorClass?: string;
  /** 名前の横の小さな印（休み希望の「希望」、休み希望なのに予定に入っている「⚠休み希望」） */
  badge?: { label: string; tone: "request" | "warn" | "fixed" };
  /** 休み希望の担当者は、淡いオレンジの背景と濃いオレンジの文字で目立たせる */
  holidayRequest?: boolean;
  /** 休み希望の時間帯。終日は付けない。AM / PM のみ */
  periodLabel?: "AM" | "PM" | null;
};

const SIZE_CLASSES = {
  lg: "min-h-12 px-4 py-2 text-2xl md:min-h-14 md:px-5 md:text-3xl",
  md: "min-h-11 px-4 py-1.5 text-xl",
  sm: "min-h-8 px-3 py-1 text-lg md:min-h-9 md:px-3.5 md:text-xl",
  /** スマホと iPad 縦は詰め、横向きと PC で大きくする */
  xs: "min-h-6 whitespace-nowrap px-1.5 py-0.5 text-[11px] leading-tight sm:min-h-8 sm:px-2 sm:py-0.5 sm:text-sm md:min-h-8 md:px-2 md:text-base lg:min-h-12 lg:px-3 lg:py-1 lg:text-2xl",
  /** 常時表示のスマホ向け。スマホの文字は上げず、iPad では4人横並びを優先する */
  phone:
    "min-h-5 whitespace-nowrap px-1 py-px text-[10px] leading-tight sm:min-h-8 sm:px-2 sm:py-0.5 sm:text-sm md:min-h-8 md:px-2 md:text-base lg:min-h-12 lg:px-3 lg:py-1 lg:text-2xl",
  always: "min-h-11 whitespace-nowrap px-3 py-1 text-[22px] leading-tight",
  alwaysMid: "min-h-10 whitespace-nowrap px-2.5 py-1 text-[18px] leading-tight",
  alwaysMany: "min-h-9 whitespace-nowrap px-2 py-0.5 text-[16px] leading-tight",
} as const;

const BADGE_CLASSES = {
  request: "bg-orange-200 text-orange-900",
  warn: "bg-amber-400 text-red-800 ring-1 ring-red-600",
  fixed: "bg-slate-200 text-slate-800",
} as const;

/** ホワイトボードの名前マグネット風の社員名ラベル */
export function NameMagnet({
  member,
  size = "lg",
  badge,
  holidayRequest = false,
  periodLabel,
  colorClass,
}: NameMagnetProps) {
  return (
    <span
      className={`inline-flex max-w-full items-center break-words rounded-full border-2 font-bold leading-tight shadow-sm ${
        holidayRequest
          ? size === "xs" || size === "phone"
            ? "min-h-6 whitespace-nowrap border-orange-400 bg-orange-100 px-1.5 py-0.5 text-[11px] font-bold text-orange-800 sm:min-h-8 sm:px-2 sm:text-sm md:min-h-8 md:px-2 md:text-base lg:min-h-12 lg:px-3 lg:text-2xl"
            : size === "always" || size === "alwaysMid" || size === "alwaysMany"
              ? `${SIZE_CLASSES[size]} border-orange-400 bg-orange-100 font-bold text-orange-800`
              : "min-h-14 border-orange-400 bg-orange-100 px-4 py-2 text-[1.7rem] font-bold text-orange-800 md:min-h-16 md:px-5 md:text-[2rem]"
          : `${SIZE_CLASSES[size]} ${colorClass ?? magnetColorClass(member.id)}`
      }`}
    >
      {holidayRequest && (periodLabel === "AM" || periodLabel === "PM")
        ? `${member.name}（${periodLabel}）`
        : member.name}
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
