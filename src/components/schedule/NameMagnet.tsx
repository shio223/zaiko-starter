import type { ScheduleMember } from "@/lib/types/schedule";
import { magnetColorClass } from "@/lib/utils/schedule";

type NameMagnetProps = {
  member: Pick<ScheduleMember, "id" | "name">;
  size?: "lg" | "md";
};

const SIZE_CLASSES = {
  lg: "min-h-12 px-4 py-2 text-2xl md:min-h-14 md:px-5 md:text-3xl",
  md: "min-h-11 px-4 py-1.5 text-xl",
} as const;

/** ホワイトボードの名前マグネット風の社員名ラベル */
export function NameMagnet({ member, size = "lg" }: NameMagnetProps) {
  return (
    <span
      className={`inline-flex max-w-full items-center break-words rounded-full border-2 font-bold leading-tight shadow-sm ${SIZE_CLASSES[size]} ${magnetColorClass(member.id)}`}
    >
      {member.name}
    </span>
  );
}
