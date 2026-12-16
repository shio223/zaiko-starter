/** 041 未適用時に is_factory_work 列が無い */
export function isMissingFactoryWorkColumn(
  error: { message?: string; code?: string } | null
): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  if (!message.includes("is_factory_work")) return false;
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("does not exist") ||
    message.includes("schema cache") ||
    message.includes("Could not find")
  );
}
