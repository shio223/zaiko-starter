import { normalizeCaseOwner } from "@/lib/schedule/case-owner";

type CaseOwnerStampProps = {
  name?: string | null;
  size?: "xs" | "sm" | "md" | "lg";
  /** チケット幅に合わせて直径を決める（月間予定の狭いカード向け） */
  boxPx?: number;
};

const SIZE = {
  xs: { box: 24, font: 9 },
  sm: { box: 34, font: 12 },
  md: { box: 44, font: 15 },
  lg: { box: 58, font: 20 },
} as const;

/**
 * 月間チケット幅からハンコ直径を決める。
 * boardWidth（スクロール枠の幅）が狭いときだけ 22〜28px にし、iPad / PC は従来サイズを維持する。
 */
export function stampBoxForTicketWidth(width: number, boardWidth?: number | null): number {
  const phone = typeof boardWidth === "number" && boardWidth > 0 && boardWidth < 600;
  if (phone) {
    if (width <= 72) return 22;
    if (width <= 100) return 24;
    return 28;
  }
  // iPad の「小」など狭いチケット幅ではハンコも追従して文字と重ならないようにする
  if (width <= 96) return 26;
  if (width <= 120) return 30;
  if (width <= 140) return 34;
  if (width <= 160) return 34;
  return 44;
}

function fontForBox(box: number): number {
  if (box <= 22) return 8;
  if (box <= 24) return 9;
  if (box <= 28) return 10;
  if (box <= 34) return 12;
  if (box <= 44) return 15;
  return 20;
}

/** 案件担当者の丸型スタンプ。未設定のときは表示しない */
export function CaseOwnerStamp({ name, size = "md", boxPx }: CaseOwnerStampProps) {
  const owner = normalizeCaseOwner(name);
  if (!owner) return null;
  const chars = Array.from(owner);
  const box = boxPx ?? SIZE[size].box;
  const font = boxPx ? fontForBox(boxPx) : SIZE[size].font;
  const border = box <= 28 ? 1.5 : 2;
  return (
    <span
      aria-label={`案件担当者 ${owner}`}
      title={`案件担当者 ${owner}`}
      className="pointer-events-none inline-flex shrink-0 flex-col items-center justify-center font-bold leading-none"
      style={{
        width: box,
        height: box,
        borderRadius: "9999px",
        border: `${border}px solid #c2410c`,
        boxShadow: "inset 0 0 0 1px #c2410c",
        color: "#c2410c",
        backgroundColor: "rgba(255, 255, 255, 0.92)",
        transform: "rotate(-8deg)",
        fontFamily: '"Hiragino Mincho ProN", "Yu Mincho", "MS Mincho", serif',
      }}
    >
      {chars.map((char) => (
        <span key={char} style={{ fontSize: font, lineHeight: 1.05 }}>
          {char}
        </span>
      ))}
    </span>
  );
}
