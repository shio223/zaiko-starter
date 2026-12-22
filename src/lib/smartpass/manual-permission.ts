/** 登録情報と管理者判定だけで、SmartPass手入力を許可するか決める。 */
export function smartpassManualEditAllowed(input: {
  status: string | null;
  accessMode: string | null;
  ownershipType: string | null;
  admin: boolean;
}): boolean {
  if (input.status !== "active") return false;
  if (input.accessMode === "schedule_display") return false;
  if (input.ownershipType === "shared") return true;
  return input.admin && input.ownershipType === "personal";
}
