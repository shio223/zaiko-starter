export const CASE_OWNERS = ["衣笠", "蔵元", "深澤", "塩田", "社長"] as const;

export type CaseOwner = (typeof CASE_OWNERS)[number];

export function normalizeCaseOwner(value: unknown): CaseOwner | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return (CASE_OWNERS as readonly string[]).includes(name) ? (name as CaseOwner) : null;
}

export function isMissingCaseOwnerColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    message.includes("case_owner")
  );
}
