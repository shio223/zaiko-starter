/** 売上完。右下の小さな緑枠。背景は透明で、傾かない。クリックは通す。 */
export function SalesCompleteStamp({ cardWidth }: { cardWidth?: number }) {
  const narrow = typeof cardWidth === "number" && cardWidth < 96;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute bottom-0.5 right-0.5 z-20"
      style={{
        border: "1px solid #166534",
        color: "#14532d",
        backgroundColor: "transparent",
        padding: narrow ? "0 2px" : "0 3px",
        fontWeight: 700,
        fontSize: narrow ? 8 : 11,
        lineHeight: 1.15,
        letterSpacing: "0.04em",
        whiteSpace: "nowrap",
      }}
    >
      売上完
    </span>
  );
}
