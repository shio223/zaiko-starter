export type SalesStatus = "unset" | "completed" | "none";

export function salesStatusOf(row: {
  sales_completed?: boolean | null;
  sales_none?: boolean | null;
}): SalesStatus {
  if (row.sales_none) return "none";
  if (row.sales_completed) return "completed";
  return "unset";
}

export function salesStatusPatch(status: SalesStatus): {
  sales_completed: boolean;
  sales_none: boolean;
} {
  if (status === "completed") return { sales_completed: true, sales_none: false };
  if (status === "none") return { sales_completed: false, sales_none: true };
  return { sales_completed: false, sales_none: false };
}

export function isMissingSalesNoneColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("sales_none")
  );
}
