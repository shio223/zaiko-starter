/** 売上完。背景は透明で、チケットの文字が読める透明度。クリックは通す。 */
export function SalesCompleteStamp() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute left-1/2 top-1/2 z-20"
      style={{
        transform: "translate(-50%, -50%) rotate(-14deg)",
        border: "3px solid #dc2626",
        color: "#dc2626",
        backgroundColor: "transparent",
        opacity: 0.72,
        padding: "2px 6px",
        fontFamily: '"Hiragino Mincho ProN", "Yu Mincho", "MS Mincho", serif',
        fontWeight: 700,
        fontSize: 18,
        lineHeight: 1.1,
        letterSpacing: "0.08em",
        whiteSpace: "nowrap",
      }}
    >
      売上完
    </span>
  );
}
