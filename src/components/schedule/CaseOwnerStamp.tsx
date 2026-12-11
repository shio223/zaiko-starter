import { normalizeCaseOwner } from "@/lib/schedule/case-owner";

type CaseOwnerStampProps = {
  name?: string | null;
  size?: "sm" | "md" | "lg";
};

const SIZE = {
  sm: { box: 34, font: 12 },
  md: { box: 44, font: 15 },
  lg: { box: 58, font: 20 },
} as const;

/** 案件担当者の丸型スタンプ。未設定のときは表示しない */
export function CaseOwnerStamp({ name, size = "md" }: CaseOwnerStampProps) {
  const owner = normalizeCaseOwner(name);
  if (!owner) return null;
  const chars = Array.from(owner);
  const metrics = SIZE[size];
  return (
    <span
      aria-label={`案件担当者 ${owner}`}
      title={`案件担当者 ${owner}`}
      className="pointer-events-none inline-flex shrink-0 flex-col items-center justify-center font-bold leading-none"
      style={{
        width: metrics.box,
        height: metrics.box,
        borderRadius: "9999px",
        border: "2px solid #c2410c",
        boxShadow: "inset 0 0 0 1px #c2410c",
        color: "#c2410c",
        backgroundColor: "rgba(255, 255, 255, 0.92)",
        transform: "rotate(-8deg)",
        fontFamily: '"Hiragino Mincho ProN", "Yu Mincho", "MS Mincho", serif',
      }}
    >
      {chars.map((char) => (
        <span key={char} style={{ fontSize: metrics.font, lineHeight: 1.05 }}>
          {char}
        </span>
      ))}
    </span>
  );
}
