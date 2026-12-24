/** 論理削除列がまだ無い環境でも、既存の予定取得を止めない。 */
export function isMissingScheduleDeletedAt(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("deleted_at")
  );
}
