/** 売上完。右下の小さな塗りつぶし。角丸も傾きもない。クリックは通す。 */
export function SalesCompleteStamp({ cardWidth }: { cardWidth?: number }) {
  const narrow = typeof cardWidth === "number" && cardWidth < 96;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute bottom-0.5 right-0.5 z-20"
      style={{
        border: "none",
        borderRadius: 0,
        color: "#ffffff",
        backgroundColor: "#374151",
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
